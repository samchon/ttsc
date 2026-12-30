import type { ClientEntry } from "./ClientEntry";
import type { ClientRegistryOptions } from "./ClientRegistryOptions";
import type { ManagedClient } from "./ManagedClient";
import { findClientEntryByRoot } from "./findClientEntryByRoot";
import { rootKey } from "./serverResolution";

/**
 * Own the language clients of an editor window, one per project root.
 *
 * Plans run one after another, because two overlapping plans could start two
 * servers for one root. A plan never waits for a server to become ready: a
 * project load can take minutes or never finish, and the other projects and the
 * restart command must not depend on it.
 *
 * A root whose server failed to start is not started again by itself. Editor
 * events arrive with every opened file, and each would repeat the same
 * failure.
 *
 * A client that no document needs can stay for a while, because a look into
 * another project closes and reopens the same files, and each new server loads
 * its Program again. Their number and their time are limited.
 *
 * @evidence contracts/common.md#principled-implementation
 *   A promise chain orders plans, each entry's first start settles on its own,
 *   and a client is current only while its entry is registered.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   The class owns client lifetime only. Root planning, launch options and
 *   message wording stay with the extension.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Failures are reported once and remembered with their launcher; no delay or
 *   repeated attempt hides a server that cannot start.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain why plans are ordered, why readiness is not part
 *   of a plan and why a failed root waits for the user.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Roots are compared through the shared physical identity key, which handles
 *   case and link aliases of each system.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Opening is one map lookup. Finding or stopping a root scans the r open
 *   entries, which are projects and not files.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   One client serves every request of its root, including those that arrive
 *   while it starts and those after a short absence of its documents.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   At most `idleLimit` unused clients stay, each for `idleTimeout`. An entry
 *   that ends cancels its timer and releases its resources. A failure record
 *   is two strings per root and is dropped by a successful start.
 */
export class ClientRegistry<C extends ManagedClient> {
  private readonly entries = new Map<string, ClientEntry<C>>();
  /** Launcher that failed, by root identity. */
  private readonly failures = new Map<string, string>();
  /** Cancels the end of each unused entry, the longest unused one first. */
  private readonly unused = new Map<ClientEntry<C>, () => void>();
  private readonly options: ClientRegistryOptions;
  private closed = false;
  private queue: Promise<void> = Promise.resolve();

  public constructor(options: ClientRegistryOptions) {
    this.options = options;
  }

  /**
   * Run a plan after the earlier ones. Settles when it ended, also after a
   * failure, which is reported. A closed registry skips it.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Chaining on the settled predecessor keeps the order after a failure.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   One queue serves editor events, commands and configuration changes.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   A failure is reported and does not stop the queue silently.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc states order, settlement and the closed case.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   It orders in-memory tasks and touches no path or process.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   It appends one promise per task.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Each plan reads the editor state of its own moment.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   A finished task leaves only the settled tail of the chain.
   */
  public enqueue(task: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      try {
        await task();
      } catch (error) {
        this.options.onTaskFailure(error);
      }
    });
    return this.queue;
  }

  /**
   * Start a client for a root that has none, without waiting for its server.
   *
   * `launcher` names one version of the server and its config. After a failed
   * start, the same one is tried again only with `retry`, which stands for a
   * decision of the user. An unused client of another one ends first, so an
   * upgrade takes effect when a project is opened again, as if its server had
   * not stayed.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The entry is registered before its start settles, so a stop or a request
   *   can reach a server that is not ready.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   The caller passes a factory, which runs only when a client is needed.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   A failed start is reported unless this registry ended the client.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc states that the start is not awaited, what retry means and when an
   *   open client is replaced.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   It uses the identity key and launcher that the caller resolved.
   *
   * @evidence contracts/performance.md#efficient-algorithms
   *   Map lookups decide whether a client is created or replaced.
   *
   * @evidence contracts/performance.md#reuse-equivalent-work
   *   An open root keeps its client, also while that client starts. Only an
   *   unused client of another launcher is not reused.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   A failed start removes its entry and releases its resources once.
   */
  public async open(props: {
    create: () => Pick<ClientEntry<C>, "client" | "release">;
    id: string;
    launcher: string;
    retry: boolean;
    root: string;
  }): Promise<void> {
    const { id, launcher, root } = props;
    const present = this.entries.get(id);
    if (present !== undefined) {
      if (!this.unused.has(present) || present.launcher === launcher) return;
      await this.stop([present]);
    }
    if (!props.retry && this.failures.get(id) === launcher) return;
    const { client, release } = props.create();
    const ready = client.launch();
    const entry: ClientEntry<C> = {
      client,
      id,
      launcher,
      ready,
      release,
      root,
    };
    this.entries.set(id, entry);
    ready.then(
      () => {
        if (this.entries.get(id) === entry) this.failures.delete(id);
      },
      (error: unknown) => {
        if (this.entries.get(id) !== entry) return;
        this.entries.delete(id);
        this.use(entry);
        this.failures.set(id, launcher);
        release();
        this.options.onStartFailure(root, error);
      },
    );
  }

  /**
   * Entries that are open now, ready or starting.
   *
   * @evidence contracts/common.md#principled-implementation
   *   A copy stays valid while later plans change the registry.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   Planning and commands read one list instead of the internal map.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Starting entries are included and recognizable by their ready promise.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc states which entries are listed.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   It copies in-memory records.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   It copies one record per open project.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   The list changes with every plan, so no copy is kept.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   The caller owns the returned array.
   */
  public list(): ClientEntry<C>[] {
    return [...this.entries.values()];
  }

  /**
   * The open entry of a root, by its stored spelling or its identity.
   *
   * @evidence contracts/common.md#principled-implementation
   *   findClientEntryByRoot owns the order of the two comparisons.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   Routing and stopping share this lookup.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   A missing root gives undefined instead of another project's client.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc names both ways a root can match.
   *
   * @evidence contracts/portability.md#os-neutral-implementation
   *   The identity key handles case and link aliases of each system.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   findClientEntryByRoot documents the scan over open projects.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   It reads the current entries on each call.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   It retains nothing.
   */
  public find(root: string): ClientEntry<C> | undefined {
    return findClientEntryByRoot(
      this.entries.values(),
      this.entries,
      root,
      (value) => rootKey(value),
    );
  }

  /**
   * Stop these entries together. A failure is reported and the others continue.
   *
   * A replacement for the same root must follow the end of the old server,
   * because both register the same editor commands. For a server that is still
   * starting, the wait is limited by `stopTimeout`.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Entries leave the registry first, so no request reaches a client that
   *   ends, and its later failure is not reported as a failed start.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   Ready and starting clients differ only in the private end operation.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Every stop failure reaches the report, and resources are released in
   *   each case.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc states why a replacement waits and what limits the wait.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   The client library owns process termination on each system.
   *
   * @evidence contracts/performance.md#efficient-algorithms
   *   Stops overlap, so the slowest one decides the wait.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Stopping is an effect on each client, not a shareable result.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   Each stopped entry releases its resources exactly once.
   */
  public async stop(entries: Iterable<ClientEntry<C>>): Promise<void> {
    await Promise.all(
      [...entries]
        .filter((entry) => this.entries.get(entry.id) === entry)
        .map(async (entry) => {
          this.entries.delete(entry.id);
          this.use(entry);
          entry.client.retire();
          try {
            await this.end(entry.client);
          } catch (error) {
            this.options.onStopFailure(entry.root, error);
          } finally {
            entry.release();
          }
        }),
    );
  }

  /**
   * State which open entries no document needs. Every other entry is in use.
   *
   * An unused entry ends after `idleTimeout`, counted from the plan that first
   * left it unused. Beyond `idleLimit`, the longest unused ones end at once.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The end runs as a queued plan and looks again, so an entry that came back
   *   into use after its time expired stays open.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   The caller passes the whole set of its plan, so nothing marks entries as
   *   used one by one.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Unused entries end through the ordinary stop, which reports failures.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc states where the time starts and which entries end first.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   It compares in-memory records and touches no path or process.
   *
   * @evidence contracts/performance.md#efficient-algorithms
   *   One pass over the unused entries with constant-time lookups.
   *
   * @evidence contracts/performance.md#reuse-equivalent-work
   *   A project that is opened again in time keeps its loaded server.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   Count and time limit the unused servers, and each keeps one timer.
   */
  public async idle(entries: Iterable<ClientEntry<C>>): Promise<void> {
    const unused = new Set(entries);
    for (const entry of [...this.unused.keys()])
      if (!unused.has(entry)) this.use(entry);
    for (const entry of unused) {
      if (this.unused.has(entry) || this.entries.get(entry.id) !== entry)
        continue;
      const cancel = this.options.schedule(() => {
        void this.enqueue(async () => {
          if (this.unused.get(entry) === cancel) await this.stop([entry]);
        });
      }, this.options.idleTimeout);
      this.unused.set(entry, cancel);
    }
    const excess = Math.max(0, this.unused.size - this.options.idleLimit);
    await this.stop([...this.unused.keys()].slice(0, excess));
  }

  /**
   * Return whether an open entry is currently retained only as an idle client.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Membership in the unused map directly reflects the registry's idle state.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   Exposes the existing idle membership check so callers decide whether to
   *   re-check disk configuration before reusing an idle client.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Reads the single idle map without maintaining a second state flag.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc states the idle-client predicate.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   It checks in-memory map membership.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   One Map.has lookup.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   It reads live membership state.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   It retains nothing.
   */
  public isUnused(entry: ClientEntry<C>): boolean {
    return this.unused.has(entry);
  }

  /**
   * Skip queued plans, then stop every client after the running plan.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The flag is set before waiting, so no queued plan opens a client again.
   *
   * @evidence contracts/common.md#clear-and-simple-design
   *   Teardown reuses the ordinary stop.
   *
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Teardown waits for real stops and reports the ones that fail.
   *
   * @evidence contracts/common.md#meaningful-documentation
   *   JSDoc states the order of the three steps.
   *
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   It performs no path or process operation of its own.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   stop documents the overlapping work.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   It ends ownership and computes nothing.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   No entry survives it, and the failure records go with the registry.
   */
  public async close(): Promise<void> {
    this.closed = true;
    await this.queue;
    await this.stop(this.list());
  }

  /** Cancel the end of an unused entry, which is needed again or gone. */
  private use(entry: ClientEntry<C>): void {
    this.unused.get(entry)?.();
    this.unused.delete(entry);
  }

  /** End one client, also one whose server is not ready yet. */
  private async end(client: C): Promise<void> {
    const { starting } = client;
    if (starting === undefined) return client.stop();

    // The library refuses to stop a client that is starting, but the attempt
    // makes it end the server process. The start then fails.
    const started = starting.then(
      () => true,
      () => false,
    );
    await client.stop().catch(() => undefined);
    let cancel: (() => void) | undefined;
    const outcome = await Promise.race([
      started,
      new Promise<undefined>((resolve) => {
        cancel = this.options.schedule(
          () => resolve(undefined),
          this.options.stopTimeout,
        );
      }),
    ]);
    cancel?.();
    if (outcome === true) return client.stop();
    if (outcome === undefined) {
      // Should the server become ready after all, nobody uses it any more.
      void started
        .then((ready) => (ready ? client.stop() : undefined))
        .catch(() => undefined);
      throw new Error(
        `the server was still starting after ${this.options.stopTimeout} ms`,
      );
    }
  }
}
