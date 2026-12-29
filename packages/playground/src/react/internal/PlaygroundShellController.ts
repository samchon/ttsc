import type { ICompilerService } from "../../structures/ICompilerService";
import type { IConsoleMessage } from "../../structures/IConsoleMessage";
import type { IPlaygroundDependencyProgress } from "../../structures/IPlaygroundDependencyProgress";
import type { IPlaygroundExample } from "../../structures/IPlaygroundExample";
import type { PlaygroundBundleExecutor } from "../../structures/IPlaygroundShellProps";
import type { ITransformOptions } from "../../structures/ITransformOptions";
import {
  type PlaygroundBootPhase,
  PlaygroundCompileSession,
} from "./PlaygroundCompileSession";
import { PlaygroundCompilerLifecycle } from "./PlaygroundCompilerLifecycle";
import { PlaygroundDependencySession } from "./PlaygroundDependencySession";
import { runPlaygroundExecution } from "./PlaygroundExecuteSession";
import { PlaygroundExecutionLifecycle } from "./PlaygroundExecutionLifecycle";
import {
  type PlaygroundShareLabel,
  PlaygroundShareSession,
  decodeSharedPlaygroundSource,
} from "./PlaygroundShareSession";
import { PlaygroundSource } from "./PlaygroundSource";

/**
 * Compiler Worker client handle consumed by {@link PlaygroundShellController}.
 *
 * @evidence contracts/common.md#principled-implementation Mirrors createCompilerClient's connect and reset lifecycle methods without coupling to tgrid.
 * @evidence contracts/common.md#clear-and-simple-design Narrow two-method contract keeps client transport replaceable in unit tests.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production passes the real Worker client; tests supply plain doubles without monkey-patching.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies the client boundary under the documentation skill.
 */
export interface IPlaygroundCompilerClient {
  /**
   * Connect to or reuse the active compiler Worker service.
   *
   * @evidence contracts/common.md#principled-implementation Returns the current Worker's RPC service or rejects on boot failure.
   * @evidence contracts/common.md#clear-and-simple-design Single connection entry shared by compile, dependency and boot flows.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegates to the real transport boundary without synthesizing a fallback driver.
   * @evidence contracts/common.md#meaningful-documentation Native prose states connection role under the documentation skill.
   */
  connect(): Promise<ICompilerService>;

  /**
   * Terminate and clear the active compiler Worker.
   *
   * @evidence contracts/common.md#principled-implementation Disposes the current Worker before retry, replacement or unmount.
   * @evidence contracts/common.md#clear-and-simple-design Single teardown entry shared across recovery and cleanup paths.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Calls the supported reset boundary directly without mutating worker internals.
   * @evidence contracts/common.md#meaningful-documentation Native prose states reset role under the documentation skill.
   */
  reset(): Promise<void>;
}

/**
 * Collaborators and React state publishers consumed by
 * {@link PlaygroundShellController}.
 *
 * @evidence contracts/common.md#principled-implementation Binds live client/browser readers and UI state setters so all shell coordination runs identically in React and in DOM-free unit tests.
 * @evidence contracts/common.md#clear-and-simple-design Consolidates the six shell lifecycles and sessions under one controller options contract.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Production wires real React setters and browser APIs; tests supply plain doubles without globals or monkey-patching.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains controller injection boundaries under the documentation skill.
 */
export interface IPlaygroundShellControllerOptions {
  /** Initial editor source text. */
  initialSource: string;

  /**
   * Read the active compiler client for the current `workerUrl`.
   *
   * @evidence contracts/common.md#principled-implementation Always resolves the latest client instance without recreating sessions on client swap.
   * @evidence contracts/common.md#clear-and-simple-design Decouples client identity changes from controller instance identity.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns the live client without caching stale instances across workerUrl changes.
   * @evidence contracts/common.md#meaningful-documentation Native prose states dynamic client read under the documentation skill.
   */
  getClient: () => IPlaygroundCompilerClient;

  /**
   * Read the active preinstalled package list.
   *
   * @evidence contracts/common.md#principled-implementation Reads current preinstalled package names before dependency discovery.
   * @evidence contracts/common.md#clear-and-simple-design Keeps prop updates visible without recreating PlaygroundDependencySession.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reflects caller-supplied packages without hardcoding consumer lists.
   * @evidence contracts/common.md#meaningful-documentation Native prose states live reader role under the documentation skill.
   */
  getPreinstalledPackages: () => Iterable<string>;

  /**
   * Read the current page URL for share-link encoding.
   *
   * @evidence contracts/common.md#principled-implementation Supplies the live location URL at share time.
   * @evidence contracts/common.md#clear-and-simple-design Keeps window.location access at the browser boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reads real page location without fabricating hostnames.
   * @evidence contracts/common.md#meaningful-documentation Native prose states browser boundary under the documentation skill.
   */
  getHref: () => string;

  /**
   * Replace the browser address bar URL after encoding a share link.
   *
   * @evidence contracts/common.md#principled-implementation Updates history state without reloading or pushing noisy navigation entries.
   * @evidence contracts/common.md#clear-and-simple-design Keeps history.replaceState at the browser boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Writes only the encoded share URL produced by PlaygroundShareSession.
   * @evidence contracts/common.md#meaningful-documentation Native prose states address-bar update role under the documentation skill.
   */
  replaceUrl: (url: string) => void;

  /**
   * Read the browser clipboard handle if available.
   *
   * @evidence contracts/common.md#principled-implementation Reads clipboard availability at click time rather than assuming browser support at mount.
   * @evidence contracts/common.md#clear-and-simple-design Keeps navigator.clipboard access at the browser boundary.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns undefined when clipboard API is absent so failure feedback stays honest.
   * @evidence contracts/common.md#meaningful-documentation Native prose states clipboard reader role under the documentation skill.
   */
  getClipboard: () => Pick<Clipboard, "writeText"> | undefined;

  /**
   * Publish updated editor source text.
   *
   * @evidence contracts/common.md#principled-implementation Invoked only when PlaygroundSource accepts a changed text value.
   * @evidence contracts/common.md#clear-and-simple-design Separates React state updates from source-change invalidation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never publishes redundant renders for unchanged text.
   * @evidence contracts/common.md#meaningful-documentation Native prose states publication timing under the documentation skill.
   */
  setSource: (source: string) => void;

  /**
   * Publish updated transform options.
   *
   * @evidence contracts/common.md#principled-implementation Publishes the next option record after invalidating active compile and execution work.
   * @evidence contracts/common.md#clear-and-simple-design Keeps React option state outside controller fencing logic.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Forwards exact option records without mutating caller inputs.
   * @evidence contracts/common.md#meaningful-documentation Native prose states option publication under the documentation skill.
   */
  setOptions: (options: ITransformOptions) => void;

  /**
   * Publish the latest compile result.
   *
   * @evidence contracts/common.md#principled-implementation Receives fenced compile results from PlaygroundCompileSession.
   * @evidence contracts/common.md#clear-and-simple-design Keeps result state in the React shell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes real compile outputs without synthetic fallbacks.
   * @evidence contracts/common.md#meaningful-documentation Native prose states compile result publication under the documentation skill.
   */
  setResult: (result: ICompilerService.IResult) => void;

  /**
   * Publish the latest lint diagnostics.
   *
   * @evidence contracts/common.md#principled-implementation Receives fenced lint results or an empty list when linting is explicitly off.
   * @evidence contracts/common.md#clear-and-simple-design Keeps lint state in the React shell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never clears valid lint diagnostics on transient compile errors.
   * @evidence contracts/common.md#meaningful-documentation Native prose states lint publication under the documentation skill.
   */
  setLintDiagnostics: (diagnostics: ICompilerService.IDiagnostic[]) => void;

  /**
   * Publish the share button label.
   *
   * @evidence contracts/common.md#principled-implementation Receives epoch-fenced share clipboard feedback labels.
   * @evidence contracts/common.md#clear-and-simple-design Keeps share UI state outside PlaygroundShareSession.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reflects real clipboard success or failure.
   * @evidence contracts/common.md#meaningful-documentation Native prose states label publication under the documentation skill.
   */
  setShareLabel: (label: PlaygroundShareLabel) => void;

  /**
   * Publish or clear the share length warning banner.
   *
   * @evidence contracts/common.md#principled-implementation Reports long-URL warnings or clears them on subsequent valid shares.
   * @evidence contracts/common.md#clear-and-simple-design Keeps warning banner state in the React shell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes real URL length threshold outcomes.
   * @evidence contracts/common.md#meaningful-documentation Native prose states warning publication under the documentation skill.
   */
  setShareWarn: (warning: string | null) => void;

  /**
   * Publish whether the active source was loaded from a share URL.
   *
   * @evidence contracts/common.md#principled-implementation Set true on initial URL decode and cleared on example pick or reset.
   * @evidence contracts/common.md#clear-and-simple-design Keeps banner flag updates coordinated with source transitions.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only toggles true when URL decoding returns non-null source text.
   * @evidence contracts/common.md#meaningful-documentation Native prose states banner flag transitions under the documentation skill.
   */
  setSourceFromURL: (fromUrl: boolean) => void;

  /**
   * Update the executing spinner/disabled flag.
   *
   * @evidence contracts/common.md#principled-implementation Cleared on source/option edits, generation invalidation and current-attempt completion.
   * @evidence contracts/common.md#clear-and-simple-design Keeps execution flag updates synchronized across all cancellation paths.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Superseded attempts never clear a newer attempt's executing state.
   * @evidence contracts/common.md#meaningful-documentation Native prose states flag transitions under the documentation skill.
   */
  setExecuting: (executing: boolean) => void;

  /**
   * Publish the compiler boot phase.
   *
   * @evidence contracts/common.md#principled-implementation Receives generation-fenced booting, ready and failed transitions.
   * @evidence contracts/common.md#clear-and-simple-design Keeps boot screen switching in React.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only terminal boot or runtime failures publish failed.
   * @evidence contracts/common.md#meaningful-documentation Native prose states boot phase publication under the documentation skill.
   */
  setBootPhase: (phase: PlaygroundBootPhase) => void;

  /**
   * Publish or clear the terminal boot error.
   *
   * @evidence contracts/common.md#principled-implementation Stores the deciding boot or runtime error for the error view and clears it on reset.
   * @evidence contracts/common.md#clear-and-simple-design Keeps boot error storage in React state.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves the actual thrown value without synthesizing error text.
   * @evidence contracts/common.md#meaningful-documentation Native prose states error publication under the documentation skill.
   */
  setBootError: (error: unknown) => void;

  /**
   * Publish or clear the Execute bundle-failure banner.
   *
   * @evidence contracts/common.md#principled-implementation Cleared on generation invalidation and execution start; set on real bundle failure.
   * @evidence contracts/common.md#clear-and-simple-design Keeps banner state in the shell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes actual bundle failure descriptions.
   * @evidence contracts/common.md#meaningful-documentation Native prose states banner error publication under the documentation skill.
   */
  setBundleError: (error: string | null) => void;

  /**
   * Clear console messages before a new execution attempt.
   *
   * @evidence contracts/common.md#principled-implementation Resets console history at the start of every Execute run.
   * @evidence contracts/common.md#clear-and-simple-design Keeps console array ownership in the shell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Explicit clear prevents attributing old logs to a new failed attempt.
   * @evidence contracts/common.md#meaningful-documentation Native prose states clear timing under the documentation skill.
   */
  clearConsole: () => void;

  /**
   * Append a batched slice of console messages from the active attempt.
   *
   * @evidence contracts/common.md#principled-implementation Delivers attempt-fenced batches produced by PlaygroundConsole.
   * @evidence contracts/common.md#clear-and-simple-design Keeps incremental array updates in the React shell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves every emitted message in order without dropping entries.
   * @evidence contracts/common.md#meaningful-documentation Native prose states batch append contract under the documentation skill.
   */
  appendConsole: (messages: IConsoleMessage[]) => void;

  /**
   * Update Monaco extra-lib declarations from dependency installation.
   *
   * @evidence contracts/common.md#principled-implementation Receives full replacement or additive merge updates from PlaygroundDependencySession.
   * @evidence contracts/common.md#clear-and-simple-design Keeps extra-lib state in React for SourceEditor memoization.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes exact installed declaration maps.
   * @evidence contracts/common.md#meaningful-documentation Native prose states declaration update contract under the documentation skill.
   */
  setEditorExtraLibs: (
    next:
      | Record<string, string>
      | ((previous: Record<string, string>) => Record<string, string>),
  ) => void;

  /**
   * Publish or dismiss dependency installation progress.
   *
   * @evidence contracts/common.md#principled-implementation Receives fenced progress updates and null dismissal from PlaygroundDependencySession.
   * @evidence contracts/common.md#clear-and-simple-design Keeps modal presentation state in React.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publishes real progress states without leaving stale modals after reset.
   * @evidence contracts/common.md#meaningful-documentation Native prose states progress publication under the documentation skill.
   */
  setDependencyProgress: (
    progress: IPlaygroundDependencyProgress | null,
  ) => void;

  /**
   * Publish the active dependency package chips list.
   *
   * @evidence contracts/common.md#principled-implementation Receives active package lists or empty arrays on reset from PlaygroundDependencySession.
   * @evidence contracts/common.md#clear-and-simple-design Keeps chip state in React.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reflects the exact requested package names.
   * @evidence contracts/common.md#meaningful-documentation Native prose states package chip publication under the documentation skill.
   */
  setDependencyPackageNames: (packages: string[]) => void;
}

/**
 * Single DOM-free coordinator owning `PlaygroundShell`'s compiler, execution,
 * source, dependency, compile and share lifecycles.
 *
 * Keeps all cross-session invalidation, URL initialization, client binding,
 * example selection, reset and Execute wiring out of React hooks so every
 * coordination path is directly unit-testable without a DOM.
 *
 * @evidence contracts/common.md#principled-implementation Owns and coordinates the six playground lifecycles so source edits, option changes, client swaps, retries and unmount maintain one consistent fencing order.
 * @evidence contracts/common.md#clear-and-simple-design Replaces six manual React refs and effect bodies with one DOM-free controller while PlaygroundShell owns only React state and JSX layout.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every transition delegates to the underlying lifecycles without duplicating fencing logic or fabricating compiler readiness.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain controller ownership and React decoupling under the documentation skill.
 */
export class PlaygroundShellController {
  private readonly compilerLifecycle = new PlaygroundCompilerLifecycle();
  private readonly executionLifecycle = new PlaygroundExecutionLifecycle();
  private readonly source: PlaygroundSource;
  private readonly dependencies: PlaygroundDependencySession;
  private readonly compile: PlaygroundCompileSession;
  private readonly shareSession: PlaygroundShareSession;

  public constructor(
    private readonly options: IPlaygroundShellControllerOptions,
  ) {
    this.source = new PlaygroundSource(options.initialSource);
    const connect = (): Promise<ICompilerService> =>
      options.getClient().connect();
    const resetClient = (): Promise<void> => options.getClient().reset();

    this.dependencies = new PlaygroundDependencySession({
      lifecycle: this.compilerLifecycle,
      source: this.source,
      preinstalledPackages: () => options.getPreinstalledPackages(),
      connect,
      resetClient,
      onEditorLibs: options.setEditorExtraLibs,
      onProgress: options.setDependencyProgress,
      onPackages: options.setDependencyPackageNames,
    });

    this.compile = new PlaygroundCompileSession({
      lifecycle: this.compilerLifecycle,
      dependencies: this.dependencies,
      connect,
      resetClient,
      onResult: options.setResult,
      onLintDiagnostics: options.setLintDiagnostics,
      onBootPhase: options.setBootPhase,
      onBootError: options.setBootError,
      onGenerationInvalidated: (reason, publishState) => {
        this.executionLifecycle.invalidate(reason);
        if (publishState) {
          options.setExecuting(false);
          options.setBundleError(null);
        }
      },
    });

    this.shareSession = new PlaygroundShareSession({
      getSource: () => this.source.text,
      getHref: () => options.getHref(),
      replaceUrl: (url) => options.replaceUrl(url),
      getClipboard: () => options.getClipboard(),
      onLabel: options.setShareLabel,
      onWarning: options.setShareWarn,
    });
  }

  /**
   * Apply a user or programmatic source change, invalidating pending compile,
   * dependency and execution work when the text actually changed.
   *
   * @evidence contracts/common.md#principled-implementation Delegates change detection to PlaygroundSource so equal text triggers zero invalidations or renders.
   * @evidence contracts/common.md#clear-and-simple-design Centralizes source-edit fencing in one method reused by typing, URL loading, examples and Reset.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Invalidates compile, execution and dependency timers together rather than letting stale work settle.
   * @evidence contracts/common.md#meaningful-documentation Native prose states invalidation scope under the documentation skill.
   */
  public updateSource(next: string): void {
    this.source.update(next, () => {
      this.compile.invalidateCompile();
      this.executionLifecycle.invalidate("source changed");
      this.dependencies.cancelPending("source changed");
      this.options.setExecuting(false);
      this.options.setSource(next);
    });
  }

  /**
   * Apply a transform options change, invalidating active compile and Execute
   * attempts without replacing the compiler Worker.
   *
   * @evidence contracts/common.md#principled-implementation Advances compile epoch and aborts active execution before publishing the new options record.
   * @evidence contracts/common.md#clear-and-simple-design Keeps option invalidation beside source invalidation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Leaves the mounted Worker intact since options do not invalidate mounted dependencies.
   * @evidence contracts/common.md#meaningful-documentation Native prose states option-change fencing under the documentation skill.
   */
  public updateOptions(next: ITransformOptions): void {
    this.compile.invalidateCompile();
    this.executionLifecycle.invalidate("compiler options changed");
    this.options.setExecuting(false);
    this.options.setOptions(next);
  }

  /**
   * Decode a shared URL query string on mount and load it into the editor when
   * present. Returns `true` if shared source was loaded.
   *
   * @evidence contracts/common.md#principled-implementation Uses decodeSharedPlaygroundSource and routes non-null text through updateSource plus setSourceFromURL(true).
   * @evidence contracts/common.md#clear-and-simple-design Keeps URL mount initialization testable without window.location.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Invalid or missing share parameters leave the default script untouched.
   * @evidence contracts/common.md#meaningful-documentation Native prose states mount decode behavior under the documentation skill.
   */
  public applySharedUrl(search: string): boolean {
    const decoded = decodeSharedPlaygroundSource(search);
    if (decoded === null) return false;
    this.updateSource(decoded);
    this.options.setSourceFromURL(true);
    return true;
  }

  /**
   * Establish a fresh compiler generation for `client`, eagerly boot it, and
   * return the cleanup callback that cancels boot, fences the generation and
   * resets `client`.
   *
   * @evidence contracts/common.md#principled-implementation Pairs generation invalidation, eager boot and teardown reset into one symmetric effect lifecycle.
   * @evidence contracts/common.md#clear-and-simple-design Replaces PlaygroundShell's client useEffect body with one DOM-free method.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Cleanup suppresses UI state publication (`publishState = false`) so unmounting never triggers post-unmount renders.
   * @evidence contracts/common.md#meaningful-documentation Native prose states setup and cleanup symmetry under the documentation skill.
   */
  public bindClient(client: IPlaygroundCompilerClient): () => void {
    this.compile.invalidateGeneration("compiler client changed");
    const cancelBoot = this.compile.boot();
    return () => {
      cancelBoot();
      this.compile.invalidateGeneration(
        "compiler client disposed",
        undefined,
        false,
      );
      void client.reset();
    };
  }

  /**
   * Schedule a debounced compile when `bootPhase === "ready"` and return the
   * cleanup callback that cancels only the pending timer.
   *
   * @evidence contracts/common.md#principled-implementation Gates automatic scheduling strictly on ready boot phase and passes the authoritative source version.
   * @evidence contracts/common.md#clear-and-simple-design Replaces PlaygroundShell's compile-schedule useEffect body with one testable method.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never schedules compiles while booting or failed.
   * @evidence contracts/common.md#meaningful-documentation Native prose states ready-gate and cleanup behavior under the documentation skill.
   */
  public scheduleCompile(
    bootPhase: PlaygroundBootPhase,
    source: string,
    transformOptions: ITransformOptions,
  ): () => void {
    if (bootPhase !== "ready") return () => {};
    this.compile.schedule(source, transformOptions, this.source.version);
    return () => this.compile.cancelScheduled();
  }

  /**
   * Encode the current source into a share URL and copy it to the clipboard.
   *
   * @evidence contracts/common.md#principled-implementation Delegates directly to PlaygroundShareSession.share().
   * @evidence contracts/common.md#clear-and-simple-design Thin action forwarder for toolbar click and Cmd/Ctrl+S shortcut.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Preserves real share encoding and clipboard feedback without side paths.
   * @evidence contracts/common.md#meaningful-documentation Native prose states delegation under the documentation skill.
   */
  public share(): Promise<void> {
    return this.shareSession.share();
  }

  /**
   * Select an example by `id`, updating source and clearing the share-URL
   * banner when found. Returns `true` if an example matched.
   *
   * @evidence contracts/common.md#principled-implementation Matches by stable example id, updates source through updateSource and clears sourceFromURL.
   * @evidence contracts/common.md#clear-and-simple-design Keeps example lookup and banner clearing together outside JSX.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown ids leave current source and banner unchanged.
   * @evidence contracts/common.md#meaningful-documentation Native prose states selection contract under the documentation skill.
   */
  public pickExample(
    examples: readonly IPlaygroundExample[],
    id: string,
  ): boolean {
    const example = examples.find((entry) => entry.id === id);
    if (!example) return false;
    this.updateSource(example.source);
    this.options.setSourceFromURL(false);
    return true;
  }

  /**
   * Restore `defaultScript` and clear the share-URL banner.
   *
   * @evidence contracts/common.md#principled-implementation Routes reset through updateSource and clears sourceFromURL.
   * @evidence contracts/common.md#clear-and-simple-design Keeps Reset transitions beside example selection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reuses updateSource so identical text triggers no redundant work.
   * @evidence contracts/common.md#meaningful-documentation Native prose states reset behavior under the documentation skill.
   */
  public resetSource(defaultScript: string): void {
    this.updateSource(defaultScript);
    this.options.setSourceFromURL(false);
  }

  /**
   * Run one fenced Execute attempt when `executeBundle` is provided.
   *
   * @evidence contracts/common.md#principled-implementation Delegates directly to runPlaygroundExecution with the controller's authoritative lifecycles, source and runtime files.
   * @evidence contracts/common.md#clear-and-simple-design Eliminates per-render collaborator assembly in PlaygroundShell.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns immediately when execution is disabled instead of triggering a bundle RPC.
   * @evidence contracts/common.md#meaningful-documentation Native prose states execution delegation under the documentation skill.
   */
  public execute(
    executeBundle: PlaygroundBundleExecutor | undefined,
    transformOptions: ITransformOptions,
  ): Promise<void> {
    if (!executeBundle) return Promise.resolve();
    return runPlaygroundExecution({
      execution: this.executionLifecycle,
      lifecycle: this.compilerLifecycle,
      compiler: this.compile,
      source: this.source,
      transformOptions,
      getRuntimeFiles: () => this.dependencies.runtimeFiles,
      executeBundle,
      setExecuting: this.options.setExecuting,
      setBundleError: this.options.setBundleError,
      clearConsole: this.options.clearConsole,
      appendConsole: this.options.appendConsole,
    });
  }

  /**
   * Retry compiler boot after a terminal failure.
   *
   * @evidence contracts/common.md#principled-implementation Delegates directly to PlaygroundCompileSession.retryBoot().
   * @evidence contracts/common.md#clear-and-simple-design Single retry entry for the boot-error screen.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reuses full generation replacement and client reset without bypassing fencing.
   * @evidence contracts/common.md#meaningful-documentation Native prose states retry delegation under the documentation skill.
   */
  public retryBoot(): Promise<void> {
    return this.compile.retryBoot();
  }

  /**
   * Dispose all timers, pending fetches, compile epochs and execution attempts
   * on shell unmount.
   *
   * @evidence contracts/common.md#principled-implementation Disposes share, dependency, compile and execution lifecycles together on teardown.
   * @evidence contracts/common.md#clear-and-simple-design Replaces PlaygroundShell's unmount useEffect cleanup body with one method.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Releases every owned timer and AbortController explicitly on unmount.
   * @evidence contracts/common.md#meaningful-documentation Native prose states disposal order under the documentation skill.
   */
  public dispose(): void {
    this.shareSession.dispose();
    this.dependencies.dispose();
    this.compile.dispose();
    this.executionLifecycle.invalidate("playground unmounted");
  }
}
