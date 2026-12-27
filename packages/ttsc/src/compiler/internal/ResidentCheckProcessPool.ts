import path from "node:path";

import { runtimeExecutableIdentity } from "../../internal/runtimeExecutableIdentity";
import type { PluginContentIdentities } from "../../plugin/internal/source/PluginContentIdentities";
import { ResidentCheckProcess } from "./ResidentCheckProcess";
import type { ResidentCheckProcessOptions } from "./ResidentCheckProcessOptions";
import type { ResidentCheckProcessProtocol } from "./ResidentCheckProcessProtocol";
import type { ResidentCheckRequest } from "./ResidentCheckRequest";
import type { ResidentCheckResult } from "./ResidentCheckResult";

/**
 * Resident `check-serve` processes one watch shares among its projects.
 *
 * A host that declares `residentCheckProjects` serves several projects from one
 * process: each request names its project by the `check` argv after the
 * subcommand, and the projects' Programs share the files they parse. A watch
 * reaches one project per delegated workspace config, and one process per
 * project held each shared source once per project (samchon/ttsc#2087). The
 * pool keys a process by executable identity, plugin name and complete
 * environment, because a host reads its environment for the whole process;
 * projects whose environments differ get their own processes.
 *
 * {@link acquire} hands each project a lease. Releasing the last lease, or any
 * lease of a failed process, retires the process; releasing another lease drops
 * that project's state in the process. A later acquisition after a retirement
 * starts a fresh process.
 *
 * Every process of the watch starts here, also one that is not shared
 * ({@link start}), so the owner thread {@link prepare} opened ahead serves
 * whichever comes first.
 *
 * @evidence contracts/common.md#principled-implementation A host answers each project's request as a process started for that project would: the argv travels with the request, the environment is part of the key, and the host enters the project's working directory. Retirement follows the last user or a transport failure, which fails every lease of the process at once.
 * @evidence contracts/common.md#clear-and-simple-design The pool owns process identity and lease counting; each session keeps owning its requests, buffers and fallback through the same client shape a dedicated process has.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A second lease for a project the process already serves is refused, so two change streams never drive one project state; the caller then starts a dedicated process.
 * @evidence contracts/common.md#meaningful-documentation Native prose states sharing, keying, lease release and retirement.
 * @evidence contracts/portability.md#os-neutral-implementation Spawning, pipes and termination stay in ResidentCheckProcess; the pool compares environment entries by their native names and values.
 * @evidence contracts/performance.md#efficient-algorithms Acquisition is one map lookup and one set insertion after the caller's key; release is one set deletion and one request or retirement.
 * @evidence contracts/performance.md#reuse-equivalent-work Projects that share an executable and environment share one process and its parse cache; a project's own state stays separate.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The pool holds one entry per live process and one argv key per leased project; the last release or a failure removes the entry, and close retires every process still held. At most one prepared thread waits.
 */
export class ResidentCheckProcessPool {
  private readonly entries = new Map<string, Entry>();

  /** The owner thread {@link prepare} opened, until a process takes it. */
  private prepared: OwnerThread | undefined;

  /** The end of the last thread no process took. */
  private dismissed: Promise<void> = Promise.resolve();

  /**
   * Create an empty pool.
   *
   * @param spawn Start one process, on the given owner thread if there is one;
   *   the default starts a real {@link ResidentCheckProcess}.
   * @param open Open the owner thread of {@link prepare}; a real one by default.
   */
  public constructor(
    private readonly spawn: (
      options: ResidentCheckProcessOptions,
      thread?: OwnerThread,
    ) => ResidentCheckProcessPool.Process = (options, thread) =>
      new ResidentCheckProcess(options, thread),
    private readonly open: () => OwnerThread = ResidentCheckProcess.open,
  ) {}

  /**
   * Open the owner thread of the next process before that process is known. A
   * watch calls it while its inputs are registered, when its own thread only
   * waits, so that its first build waits for the host alone.
   *
   * A thread that dies before a process takes it is forgotten. The next process
   * then opens its own, which reports whatever keeps it from running.
   *
   * @evidence contracts/common.md#principled-implementation The thread needs no option of the host, so nothing about the process is guessed.
   * @evidence contracts/common.md#clear-and-simple-design One prepared thread stands in for the one the next process would open itself.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Forgetting a dead thread hides no fault: the process that needs one meets the same fault and reports it.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it, what it saves and what an early death means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Starting the thread belongs to ResidentCheckProcess.
   * @evidence contracts/performance.md#efficient-algorithms One thread starts beside work its caller waits for anyway.
   * @evidence contracts/performance.md#reuse-equivalent-work A second call keeps the thread that waits already.
   * @evidence contracts/performance.md#bound-retention-and-release-resources At most one thread waits, until a process takes it or dismiss ends it.
   */
  public prepare(): void {
    if (this.prepared !== undefined) return;
    const thread = this.open();
    const forget = (): void => {
      if (this.prepared === thread) this.prepared = undefined;
    };
    thread.on("error", forget);
    thread.on("exit", forget);
    this.prepared = thread;
  }

  /**
   * End the prepared thread that no process took, and await the end of every
   * such thread.
   *
   * @evidence contracts/common.md#principled-implementation The thread ends by the protocol's own retirement, and its exit event is the proof.
   * @evidence contracts/common.md#clear-and-simple-design A pool without a prepared thread has nothing to do.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A thread that a process took is never reached here.
   * @evidence contracts/common.md#meaningful-documentation The summary states whose end is awaited.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Ending the thread belongs to its protocol.
   * @evidence contracts/performance.md#efficient-algorithms One message and one event.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Ending a thread computes nothing reusable.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The waiting thread's memory is released once no process of the first build needed it.
   */
  public dismiss(): Promise<void> {
    const thread = this.prepared;
    if (thread !== undefined) {
      this.prepared = undefined;
      const ended = new Promise<void>((resolve) =>
        thread.once("exit", () => resolve()),
      );
      this.dismissed = Promise.all([this.dismissed, ended]).then(() => {});
      thread.postMessage({
        kind: "retire",
      } satisfies ResidentCheckProcessProtocol.Command);
    }
    return this.dismissed;
  }

  /**
   * Start a process that is not shared, on the prepared thread if one waits.
   *
   * @param options How to start the process.
   * @returns The process, which belongs to the caller.
   * @evidence contracts/common.md#principled-implementation The thread owns no host before, so any process can take it, and only one does.
   * @evidence contracts/common.md#clear-and-simple-design Shared and dedicated processes start through this one method.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without a waiting thread the process opens its own.
   * @evidence contracts/common.md#meaningful-documentation The summary and the result state who owns the process.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Spawning belongs to the process client.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The method starts one process.
   * @evidence contracts/performance.md#reuse-equivalent-work The prepared thread's start is not repeated.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The pool gives up the thread with the process that takes it.
   */
  public start(
    options: ResidentCheckProcessOptions,
  ): ResidentCheckProcessPool.Process {
    const thread = this.prepared;
    this.prepared = undefined;
    return this.spawn(options, thread);
  }

  /**
   * Lease the process of `key` for `project`, starting it with `options` when
   * none runs. Returns undefined when that process already serves `project`.
   *
   * @param key Identity from {@link ResidentCheckProcessPool.key}, or undefined
   *   if the executable could not be identified for sharing.
   * @param options How to start the process; only the first lessee's are used.
   * @param project The `check` argv after its subcommand.
   * @evidence contracts/common.md#principled-implementation A process is shared only under its full key, and one project holds at most one lease on it.
   * @evidence contracts/common.md#clear-and-simple-design One lookup selects or starts the process and one lease object carries the project.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A duplicate project is refused rather than merged into another session's change stream.
   * @evidence contracts/common.md#meaningful-documentation Prose states the start, reuse and refusal cases.
   * @evidence contracts/portability.md#os-neutral-implementation The lease sends the same argv snapshot that identified its project. Spawning stays in the injected starter.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup, one set lookup and insertion, and one argv serialization.
   * @evidence contracts/performance.md#reuse-equivalent-work A later project with the same key reuses the running process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources An entry exists only while a lease holds it; the lease's release removes the project and the last one removes the entry.
   */
  public acquire(
    key: string | undefined,
    options: ResidentCheckProcessOptions,
    project: readonly string[],
  ): ResidentCheckProcessPool.Process | undefined {
    if (key === undefined) return undefined;
    const args = [...project];
    const name = JSON.stringify(args);
    let entry = this.entries.get(key);
    if (entry?.projects.has(name) === true) return undefined;
    if (entry === undefined) {
      entry = { process: this.start(options), projects: new Set() };
      this.entries.set(key, entry);
    }
    entry.projects.add(name);
    return new Lease(this.entries, key, entry, name, args);
  }

  /**
   * Retire every process still held and a thread none took, and await their
   * end.
   *
   * @evidence contracts/common.md#principled-implementation Every held process closes, and each failure is reported after all have settled.
   * @evidence contracts/common.md#clear-and-simple-design The pool clears its entries before closing, so no lease can reach a closing process through it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed close is reported, not swallowed.
   * @evidence contracts/common.md#meaningful-documentation The summary states the retirement and the join.
   * @evidence contracts/portability.md#os-neutral-implementation Termination stays in each process client.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the live entries.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Shutdown computes nothing to share.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every process still held is closed, the map is emptied and a waiting thread ends.
   */
  public async close(): Promise<void> {
    const entries = [...this.entries.values()];
    this.entries.clear();
    const results = await Promise.allSettled([
      this.dismiss(),
      ...entries.map((entry) => entry.process.close()),
    ]);
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length !== 0)
      throw new AggregateError(
        errors,
        "ttsc: resident check pool shutdown failed",
      );
  }
}

export namespace ResidentCheckProcessPool {
  /**
   * The client surface a session drives, shared by a dedicated process and a
   * lease.
   *
   * @evidence contracts/common.md#principled-implementation The type is the subset of the process client a session calls.
   * @evidence contracts/common.md#clear-and-simple-design A session drives a lease and a dedicated process through the same members.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The members come from the real client by Pick, not a parallel declaration.
   * @evidence contracts/common.md#meaningful-documentation The summary states who implements it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type performs no operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type holds no resource.
   */
  export type Process = Pick<
    ResidentCheckProcess,
    "close" | "dispose" | "request" | "waitForExit"
  >;

  /**
   * Identify a shareable process from its executable, plugin name and
   * environment. Windows can change an executable's ctime on launch. The shared
   * executable identity uses ctime to validate bytes but leaves it out of the
   * key, so a new project can join the process that just started. If the
   * executable cannot be identified, use the dedicated spawn path.
   *
   * @param binary The host executable.
   * @param name The plugin name, when it has one.
   * @param env The complete environment the process starts with.
   * @param identities The invocation's executable digest store, if available.
   * @evidence contracts/common.md#principled-implementation The key holds every input the host reads for the whole process, so projects share a process only when a process of their own would see the same values.
   * @evidence contracts/common.md#clear-and-simple-design One JSON tuple of executable path and the shared executable fingerprint, plugin name and sorted environment entries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No variable is dropped from the key by name.
   * @evidence contracts/common.md#meaningful-documentation The summary names each part of the identity.
   * @evidence contracts/portability.md#os-neutral-implementation The shared executable fingerprint preserves native file identity. Environment names retain their supplied spelling.
   * @evidence contracts/performance.md#efficient-algorithms A proven fingerprint needs only executable and record metadata reads and a small record read. Otherwise the shared owner hashes one stream. The other work is one environment sort and one serialization.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller supplies its already open digest store. A current record supplies unchanged bytes and a changed timestamp requires new proof without itself splitting the pool.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
   */
  export function key(
    binary: string,
    name: string | undefined,
    env: NodeJS.ProcessEnv,
    identities?: PluginContentIdentities.Store,
  ): string | undefined {
    const executable = path.resolve(binary);
    const identity = runtimeExecutableIdentity(executable, identities);
    if (identity === undefined) return undefined;
    const entries = Object.entries(env)
      .filter((entry): entry is [string, string] => entry[1] !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return JSON.stringify([executable, identity, name, entries]);
  }
}

/** A thread that can own one process. */
type OwnerThread = ReturnType<typeof ResidentCheckProcess.open>;

/** One live process and the projects leased on it. */
interface Entry {
  process: ResidentCheckProcessPool.Process;
  projects: Set<string>;
  failed?: true;
}

/** One project's use of a pooled process. */
class Lease implements ResidentCheckProcessPool.Process {
  private released: Promise<void> | undefined;
  private retiring = false;
  private refusal: Error | undefined;

  public constructor(
    private readonly entries: Map<string, Entry>,
    private readonly key: string,
    private readonly entry: Entry,
    private readonly name: string,
    private readonly project: string[],
  ) {}

  /** A local refusal leaves the other leases on this process intact. */
  public get releaseError(): Error | undefined {
    if (this.released === undefined) return undefined;
    return (this.refusal ??= new Error("ttsc: resident check lease released"));
  }

  public request(payload: ResidentCheckRequest): Promise<ResidentCheckResult> {
    const refused = this.releaseError;
    if (refused !== undefined) return Promise.reject(refused);
    return this.entry.process
      .request({ ...payload, project: this.project }, this)
      .catch((error: unknown) => {
        if (this.refusal === undefined || error !== this.refusal) this.fail();
        throw error;
      });
  }

  public dispose(): void {
    if (this.released !== undefined) return;
    this.entry.projects.delete(this.name);
    if (this.entry.failed === true || this.entry.projects.size === 0) {
      this.released = this.retire();
      return;
    }
    this.released = this.entry.process
      .request({ project: this.project, release: true })
      .then(
        () => {},
        () => {
          this.fail();
          return this.entry.process.waitForExit();
        },
      );
  }

  public waitForExit(): Promise<void> {
    return this.released ?? this.entry.process.waitForExit();
  }

  public async close(): Promise<void> {
    this.dispose();
    await this.released;
    if (this.retiring) await this.entry.process.close();
  }

  /** Mark the process failed, so every lease retires instead of releasing. */
  private fail(): void {
    this.entry.failed = true;
    if (this.entries.get(this.key) === this.entry)
      this.entries.delete(this.key);
    this.entry.process.dispose();
  }

  private retire(): Promise<void> {
    this.retiring = true;
    if (this.entries.get(this.key) === this.entry)
      this.entries.delete(this.key);
    this.entry.process.dispose();
    return this.entry.process.waitForExit();
  }
}
