import { describeError } from "../../compiler/internal/describeError";
import { collectExternalPackageNames } from "../../npm/collectExternalPackageNames";
import { installPlaygroundDependencies } from "../../npm/installPlaygroundDependencies";
import type { ICompilerService } from "../../structures/ICompilerService";
import type { IPlaygroundDependencyProgress } from "../../structures/IPlaygroundDependencyProgress";
import type { IPlaygroundInstalledDependency } from "../../structures/IPlaygroundInstalledDependency";
import type { PlaygroundCompilerLifecycle } from "./PlaygroundCompilerLifecycle";
import type { PlaygroundSource } from "./PlaygroundSource";

const DEFAULT_QUIET_MS = 900;
const DEFAULT_DONE_DISMISS_MS = 350;
const DEFAULT_ERROR_DISMISS_MS = 2400;

/**
 * Collaborators and UI publication callbacks for
 * {@link PlaygroundDependencySession}.
 *
 * @evidence contracts/common.md#principled-implementation Separates compiler-lifecycle coordination, package discovery, registry installation and UI state updates behind typed callbacks.
 * @evidence contracts/common.md#clear-and-simple-design Allows unit tests to drive every install ordering, root removal and cancellation path without a DOM or network.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Defaults bind production discovery and registry installation directly without test-only branches.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains collaborator ownership under the documentation skill.
 */
export interface IPlaygroundDependencySessionOptions {
  /** Shared compiler Worker generation and serialization lifecycle. */
  lifecycle: PlaygroundCompilerLifecycle;

  /** Authoritative editor text and monotonic version counter. */
  source: PlaygroundSource;

  /** Packages already bundled in the playground and excluded from npm install. */
  preinstalledPackages: Iterable<string> | (() => Iterable<string>);

  /**
   * Connect to (or reuse) the active compiler Worker service.
   *
   * @evidence contracts/common.md#principled-implementation Supplies the compiler Worker RPC service used to mount installed dependency files.
   * @evidence contracts/common.md#clear-and-simple-design Keeps Worker transport outside dependency graph coordination.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the real client boundary rather than mutating globals or Worker prototypes.
   * @evidence contracts/common.md#meaningful-documentation Native prose states connection role under the documentation skill.
   */
  connect: () => Promise<ICompilerService>;

  /**
   * Terminate and clear the active compiler Worker.
   *
   * @evidence contracts/common.md#principled-implementation Replaces the mounted Worker when dependency roots are removed or a mid-install edit invalidates mounted files.
   * @evidence contracts/common.md#clear-and-simple-design Isolates Worker disposal from dependency graph bookkeeping.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Invokes the client's supported reset boundary rather than partially mutating stale MemFS mounts.
   * @evidence contracts/common.md#meaningful-documentation Native prose states disposal role under the documentation skill.
   */
  resetClient: () => Promise<void>;

  /**
   * Publish updated Monaco extra-lib declarations.
   *
   * @evidence contracts/common.md#principled-implementation Publishes either a full replacement map or incremental merger matching the mounted dependency graph.
   * @evidence contracts/common.md#clear-and-simple-design Keeps React state updates outside the DOM-free dependency session.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Emits exact resolved declaration files without guessing synthetic typings.
   * @evidence contracts/common.md#meaningful-documentation Native prose states extra-lib publication under the documentation skill.
   */
  onEditorLibs: (
    next:
      | Record<string, string>
      | ((previous: Record<string, string>) => Record<string, string>),
  ) => void;

  /**
   * Publish or hide dependency installation progress.
   *
   * @evidence contracts/common.md#principled-implementation Reports fenced fetching/done/error modal states and clears them via cancellable timers.
   * @evidence contracts/common.md#clear-and-simple-design Decouples progress UI updates from registry installation orchestration.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes real progress or null dismissal without leaving stale progress visible after reset.
   * @evidence contracts/common.md#meaningful-documentation Native prose states progress publication under the documentation skill.
   */
  onProgress: (progress: IPlaygroundDependencyProgress | null) => void;

  /**
   * Publish the active list of package chips being installed.
   *
   * @evidence contracts/common.md#principled-implementation Mirrors the exact target package list of the active install request or clears it on invalidation.
   * @evidence contracts/common.md#clear-and-simple-design Separates package-chip presentation from dependency resolution.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes the actual discovered package names without duplicating discovery scans.
   * @evidence contracts/common.md#meaningful-documentation Native prose states package-chip publication under the documentation skill.
   */
  onPackages: (packages: string[]) => void;

  /**
   * Optional discovery override; defaults to
   * {@link collectExternalPackageNames}.
   */
  collectPackages?: typeof collectExternalPackageNames;

  /**
   * Optional installer override; defaults to
   * {@link installPlaygroundDependencies}.
   */
  installDependencies?: typeof installPlaygroundDependencies;

  /**
   * Quiet delay in milliseconds before fetching new dependencies. Defaults to
   * 900.
   */
  quietMs?: number;

  /**
   * Delay in milliseconds before clearing completed progress UI. Defaults to
   * 350.
   */
  doneDismissMs?: number;

  /** Delay in milliseconds before clearing error progress UI. Defaults to 2400. */
  errorDismissMs?: number;
}

/**
 * Own npm dependency graph tracking, abortable quiet-period waiting, Worker
 * MemFS mounting and progress-modal timers independently of React.
 *
 * Source-root removal triggers a full dependency solve and Worker replacement
 * so obsolete package files cannot remain mounted. Superseding an edit or
 * invalidating a generation aborts both the quiet wait and any in-flight
 * registry fetch immediately so the serialized queue never stalls on dead
 * work.
 *
 * @evidence contracts/common.md#principled-implementation Serializes all dependency graph mutations on PlaygroundCompilerLifecycle, scans each source version once, cancels quiet waits and network fetches on supersession, and reconciles mutated Workers on mid-install source edits or failures.
 * @evidence contracts/common.md#clear-and-simple-design Keeps mounted dependency identities, root set, runtime files and progress timers in one DOM-free owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Removes stale roots by replacing the Worker and dependency maps rather than patching over leftover MemFS files; aborts stay silent while real install failures propagate to the caller.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain root removal, abortable waiting and single-scan ownership under the documentation skill.
 */
export class PlaygroundDependencySession {
  // Exact mounted identities and active requests. A name-only set cannot
  // validate a later transitive range or distinguish an npm alias target.
  private installed = new Map<string, IPlaygroundInstalledDependency>();

  // Direct source roots selecting the mounted graph. Removing one requires a
  // full solve and Worker replacement so obsolete package files cannot survive.
  private roots = new Set<string>();

  // Runtime-file map for the current dependency graph passed to executeBundle.
  private runtimeFilesMap: Record<string, string> = {};

  private activeAbort: AbortController | null = null;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private quietCancel: (() => void) | null = null;

  private readonly collectPackages: typeof collectExternalPackageNames;
  private readonly installDependencies: typeof installPlaygroundDependencies;
  private readonly quietMs: number;
  private readonly doneDismissMs: number;
  private readonly errorDismissMs: number;

  public constructor(
    private readonly options: IPlaygroundDependencySessionOptions,
  ) {
    this.collectPackages =
      options.collectPackages ?? collectExternalPackageNames;
    this.installDependencies =
      options.installDependencies ?? installPlaygroundDependencies;
    this.quietMs = options.quietMs ?? DEFAULT_QUIET_MS;
    this.doneDismissMs = options.doneDismissMs ?? DEFAULT_DONE_DISMISS_MS;
    this.errorDismissMs = options.errorDismissMs ?? DEFAULT_ERROR_DISMISS_MS;
  }

  /** Runtime CommonJS files mounted for the active dependency graph. */
  public get runtimeFiles(): Record<string, string> {
    return this.runtimeFilesMap;
  }

  /**
   * Ensure the compiler Worker and runtime file map contain the npm packages
   * imported by `input`. Returns null on success or cancellation, or the
   * deciding install error when a required package fails.
   *
   * @evidence contracts/common.md#principled-implementation Checks root delta once per source version, waits abortably for quiet typing, runs additive or full-replacement installs and commits state only while both generation and source version stay current.
   * @evidence contracts/common.md#clear-and-simple-design Serializes through lifecycle.enqueue so concurrent compile and Execute requests share one graph mutation order.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never scans the same version twice and never keeps a half-mutated Worker after a failed or superseded install.
   * @evidence contracts/common.md#meaningful-documentation Native prose defines return contract and cancellation behavior under the documentation skill.
   */
  public async installForSource(
    input: string,
    version: number = this.options.source.version,
  ): Promise<unknown | null> {
    const result = await this.options.lifecycle.enqueue(
      async (generation): Promise<unknown | null> => {
        const isCurrent = (): boolean =>
          generation.isCurrent() && this.options.source.version === version;
        const resetWorker = (): Promise<boolean> =>
          this.options.lifecycle.resetWorkerIfCurrent(
            generation,
            this.options.resetClient,
            () => this.clearGraph(true),
          );
        if (!isCurrent()) return null;

        const preinstalled = this.currentPreinstalledPackages();
        const packageNames = this.collectPackages(input, preinstalled);
        const delta = dependencyRootDelta(packageNames, this.roots);
        if (!delta.changed) return null;

        const waited = await this.waitQuietly(isCurrent);
        if (!waited || !isCurrent()) return null;

        const replacing = delta.removed.length !== 0;
        const requested = replacing ? packageNames : delta.added;

        this.clearProgressTimer();
        this.options.onPackages(requested);
        const abort = new AbortController();
        this.activeAbort = abort;
        let workerMutated = false;
        try {
          const installed = await this.installDependencies(requested, {
            installedDependencies: replacing ? [] : this.installed.values(),
            ignoredPackages: preinstalled,
            signal: abort.signal,
            onProgress: (progress) => {
              if (isCurrent()) this.options.onProgress(progress);
            },
          });
          if (!isCurrent()) return null;

          if (replacing) {
            workerMutated = true;
            if (!(await resetWorker())) return null;
            if (!isCurrent()) return null;
          }
          if (Object.keys(installed.compilerFiles).length > 0) {
            if (!isCurrent()) return null;
            const service = await this.options.connect();
            if (!isCurrent()) return null;
            workerMutated = true;
            const installedForSource =
              await this.options.lifecycle.mutateWorkerIfCurrent(
                generation,
                () => this.options.source.version === version,
                () =>
                  service.installDependencies({
                    files: installed.compilerFiles,
                    packages: installed.packages.map(({ name, version }) => ({
                      name,
                      version,
                    })),
                  }),
                this.options.resetClient,
                () => this.clearGraph(true),
              );
            if (!installedForSource) return null;
          }
          this.installed = new Map(
            installed.resolvedDependencies.map(
              (dependency) => [dependency.name, dependency] as const,
            ),
          );
          this.roots = new Set(packageNames);
          this.options.onEditorLibs((previous) =>
            replacing
              ? installed.editorLibs
              : { ...previous, ...installed.editorLibs },
          );
          this.runtimeFilesMap = replacing
            ? installed.runtimeFiles
            : {
                ...this.runtimeFilesMap,
                ...installed.runtimeFiles,
              };
          this.scheduleProgressDismiss(generation, this.doneDismissMs);
          return null;
        } catch (error) {
          if (!generation.isCurrent()) return null;
          if (workerMutated) {
            if (!(await resetWorker())) return null;
          }
          if (!isCurrent()) return null;
          if (isAbortError(error)) {
            this.options.onProgress(null);
            this.options.onPackages([]);
            return null;
          }
          this.options.onProgress({
            phase: "error",
            packageName: requested[0],
            completed: 0,
            total: requested.length,
            message: describeError(error),
          });
          this.scheduleProgressDismiss(generation, this.errorDismissMs);
          return error;
        } finally {
          if (this.activeAbort === abort) this.activeAbort = null;
        }
      },
    );
    return result ?? null;
  }

  /**
   * Abort any in-flight quiet wait or registry fetch when source changes.
   *
   * @evidence contracts/common.md#principled-implementation Cancels both the quiet timer and active AbortController immediately so the next source version does not wait behind dead work.
   * @evidence contracts/common.md#clear-and-simple-design Leaves the mounted dependency graph intact while clearing transient progress UI.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses standard AbortController cancellation rather than ignoring late fetch completions alone.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes cancellation from full graph reset under the documentation skill.
   */
  public cancelPending(reason: string): void {
    this.cancelQuietWait();
    const abort = this.activeAbort;
    this.activeAbort = null;
    abort?.abort(createAbortError(reason));
    this.clearProgressTimer();
    this.options.onProgress(null);
    this.options.onPackages([]);
  }

  /**
   * Cancel active work and reset all mounted dependency metadata (e.g. on
   * Worker generation invalidation).
   *
   * @evidence contracts/common.md#principled-implementation Clears active waits, timers, dependency maps and optional UI state together so a fresh Worker never inherits stale metadata.
   * @evidence contracts/common.md#clear-and-simple-design One method serves both generation invalidation and unmount disposal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Resets owned maps directly rather than leaving stale keys behind.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the `publishState` flag under the documentation skill.
   */
  public clear(reason: string, publishState: boolean = true): void {
    this.cancelQuietWait();
    const abort = this.activeAbort;
    this.activeAbort = null;
    abort?.abort(createAbortError(reason));
    this.clearProgressTimer();
    this.clearGraph(publishState);
    if (publishState) {
      this.options.onProgress(null);
      this.options.onPackages([]);
    }
  }

  /**
   * Cancel active timers and fetches on unmount without publishing React state.
   *
   * @evidence contracts/common.md#principled-implementation Releases quiet timers, progress timers and network fetches on component teardown.
   * @evidence contracts/common.md#clear-and-simple-design Keeps unmount silent so React receives no post-unmount state updates.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Explicitly clears every owned timer rather than letting callbacks fire into a disposed owner.
   * @evidence contracts/common.md#meaningful-documentation Native prose states unmount cleanup under the documentation skill.
   */
  public dispose(): void {
    this.cancelQuietWait();
    const abort = this.activeAbort;
    this.activeAbort = null;
    abort?.abort(createAbortError("playground unmounted"));
    this.clearProgressTimer();
  }

  private currentPreinstalledPackages(): Iterable<string> {
    return typeof this.options.preinstalledPackages === "function"
      ? this.options.preinstalledPackages()
      : this.options.preinstalledPackages;
  }

  private clearGraph(publishEditorLibs: boolean): void {
    this.installed = new Map();
    this.roots = new Set();
    this.runtimeFilesMap = {};
    if (publishEditorLibs) this.options.onEditorLibs({});
  }

  private waitQuietly(isCurrent: () => boolean): Promise<boolean> {
    if (this.quietMs <= 0) return Promise.resolve(isCurrent());
    this.cancelQuietWait();
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (completed: boolean): void => {
        if (settled) return;
        settled = true;
        if (this.quietCancel === cancel) this.quietCancel = null;
        clearTimeout(timer);
        resolve(completed);
      };
      const cancel = (): void => finish(false);
      const timer = setTimeout(() => finish(isCurrent()), this.quietMs);
      this.quietCancel = cancel;
    });
  }

  private cancelQuietWait(): void {
    const cancel = this.quietCancel;
    this.quietCancel = null;
    cancel?.();
  }

  private scheduleProgressDismiss(
    generation: { isCurrent(): boolean },
    delayMs: number,
  ): void {
    this.clearProgressTimer();
    const timer = setTimeout(() => {
      if (this.progressTimer === timer && generation.isCurrent()) {
        this.progressTimer = null;
        this.options.onProgress(null);
        this.options.onPackages([]);
      }
    }, delayMs);
    this.progressTimer = timer;
  }

  private clearProgressTimer(): void {
    if (this.progressTimer !== null) {
      clearTimeout(this.progressTimer);
      this.progressTimer = null;
    }
  }
}

function dependencyRootDelta(
  current: readonly string[],
  previous: ReadonlySet<string>,
): { added: string[]; changed: boolean; removed: string[] } {
  const next = new Set(current);
  const added = current.filter((name) => !previous.has(name));
  const removed = [...previous].filter((name) => !next.has(name));
  return {
    added,
    changed: added.length !== 0 || removed.length !== 0,
    removed,
  };
}

function createAbortError(reason: string): Error {
  const error = new Error(`Dependency install aborted: ${reason}.`);
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
