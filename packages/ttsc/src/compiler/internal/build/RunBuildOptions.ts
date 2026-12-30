import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { TtscBuildOptions } from "../../../structures/internal/TtscBuildOptions";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type {
  TtscDescriptorInputsHandler,
  TtscPluginSourceInputsHandler,
  TtscProjectInputsHandler,
} from "../../../structures/internal/TtscSingleFileEmitOptions";
import type { resolveTsgo } from "../resolveTsgo";
import type { BuildEdges } from "./BuildEdges";
import type { BuildExecution } from "./BuildExecution";
import type { RuntimeBuildCache } from "./RuntimeBuildCache";
import type { RuntimeIncrementalState } from "./RuntimeIncrementalState";

/**
 * Options of one {@link runBuild} call: the public build options plus the knobs
 * only ttsc's own lanes set (ttsx's private runtime builds, single-file emit,
 * watch).
 *
 * @evidence contracts/common.md#principled-implementation Public build selection is intersected with internal lane controls, preserving optional defaults while distinguishing diagnostic gating, compiler-output isolation, emitting-watch output policy and watch callbacks.
 * @evidence contracts/common.md#clear-and-simple-design Lane-specific decisions are explicit options on the shared build boundary rather than hidden global switches or duplicated compiler APIs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Internal controls express supported runtime/watch requirements; source-map and inferred-root exceptions are documented lane policies, not test-specific escape flags.
 * @evidence contracts/common.md#meaningful-documentation Native member paragraphs explain ownership, optional-state effects and the rootDir premise, with blank lines separating documented properties.
 * @evidence contracts/portability.md#os-neutral-implementation The type carries native private-output/project selection and filesystem input callbacks without embedding slash, drive or case assumptions; process/path adapters interpret those values.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export type RunBuildOptions = TtscBuildOptions & {
  /** Answers in place of the programs this build would start. */
  edges?: BuildEdges;

  /**
   * Run checks for sibling projects delegated by a CLI check host. The consumer
   * report, when supplied, establishes which diagnostics it printed.
   */
  checkWorkspaceProjects?: (
    consumerConfig: string,
    configs: readonly string[],
    ownerConfig?: string,
    consumerReport?: { result: TtscBuildResult; cwd: string },
  ) => TtscBuildResult;
  /**
   * Asynchronous counterpart to `checkWorkspaceProjects` used by watch cycles
   * so delegated workspace projects can keep their own resident sessions
   * without blocking the event loop.
   */
  checkWorkspaceProjectsAsync?: (
    consumerConfig: string,
    configs: readonly string[],
    ownerConfig?: string,
    consumerReport?: { result: TtscBuildResult; cwd: string },
  ) => Promise<TtscBuildResult>;
  /**
   * Receives what workspace ownership consulted in this build, keyed by
   * absolute path; see TtscBuildResult.workspaceInputs. The checks and the
   * emit's file transform plan each report their own record, so a consumer
   * watching the build merges them. A watch observes these paths, since their
   * changes can move a delegation or a file's transform chain.
   */
  onWorkspaceInputs?: (inputs: Readonly<Record<string, string>>) => void;
  /**
   * Requests another watch cycle because inputs this cycle published to the
   * watcher had already changed from what the cycle read.
   */
  onStaleWatchInputs?: () => void;
  /** Persistent private-runtime emit documents; absence keeps ordinary builds. */
  runtimeCacheDir?: string;
  /** Current ownership of a system runtime build's run and store paths. */
  canChangeRuntimeBuild?: (directory: string) => boolean;
  /** Owning run of this isolated output. */
  runtimeBuildRunDir?: string;

  /**
   * Told just before a compile whose result no stored build answers, so a ttsx
   * run starts its background builds only when it has something to build
   * (samchon/ttsc#2200). A restored or adopted build never calls it.
   */
  onRuntimeCompile?: () => void;

  /** Prefer a run-owned bundle for admitted runtime outputs. */
  bundleRuntimeOutputs?: boolean;

  /**
   * Skip the type-check gate of a direct-compiler emit, which is the added
   * `--noEmitOnError` guard. Configured plugin checks and native hosts still
   * apply their own diagnostic policy. It does not erase returned status or
   * make failed plugin checks successful. The ttsx dependency lane may judge
   * usable emitted output under its own policy and sets it because the entry
   * project's check is the type gate and a source-shipping dependency's own
   * config must not fail the run.
   */
  skipDiagnosticsCheck?: boolean;

  /**
   * A complete check of this Program already passed in this build: a check
   * host's acknowledged TypeScript report. The emitting compiler then runs with
   * `--noCheck`, as does one whose caller skips the diagnostics check, so it
   * emits without checking every file a second time. Syntax and emit
   * diagnostics are still reported.
   */
  programChecked?: boolean;

  /**
   * Request `--listEmittedFiles` when the user did not ask for paths. Later
   * forwarded assignments can still override this internal default, and actual
   * producer output determines what is returned. Callers locating one emitted
   * file (ttsx, single-file emit) set it.
   */
  forceListEmittedFiles?: boolean;

  /**
   * Request the selected emitting producer's output-to-source provenance.
   * Native hosts must declare support; the external compiler adapter admits
   * only its documented layout and stable-observation subset. Missing, unknown
   * or ambiguous ownership stays explicit for a routing consumer to reject.
   *
   * This request must not change compiler selection, semantic options,
   * diagnostic policy or which files are emitted. It applies to the emitting
   * phase, not earlier checks or terminal/format operations without emission.
   */
  forceEmitProvenance?: boolean;

  /**
   * Receive the module-resolution trace of the emitting direct-compiler run.
   *
   * A runtime build without native plugins records its compiler's resolution
   * answers as the proof a later run replays. The emitting run reports them
   * itself (`--traceResolution`), so they are taken from it instead of from a
   * second compiler run (samchon/ttsc#1859). The handler receives the run's
   * complete standard output and exit status; the trace is then removed from
   * the output the build returns, so a failed check shows only its own
   * diagnostics. Native hosts report their observations themselves and ignore
   * this option.
   */
  onResolutionTrace?: (output: string, status: number) => void;

  /**
   * Receive a fresh runtime build's publication instead of running it before
   * the build returns (`RuntimeBuildCache.Publication`).
   *
   * Storing a build reads every output back and replays its proof, seconds a
   * launcher would otherwise spend before its program starts
   * (samchon/ttsc#1859). A launcher that sets this advances the publication
   * while its program executes and parks the rest when the program ends first,
   * so a miss costs what an uncached run costs.
   */
  deferRuntimePublication?: (
    publication: RuntimeBuildCache.Publication,
  ) => void;

  /** Private run directory whose owner parks this process's dependency builds. */
  runtimePublicationRunDir?: string;

  /**
   * Told when a fresh runtime build is left in `runtimePublicationRunDir` for
   * its owner to park. Its proof runs later, against the stamps its compile was
   * taken under, so nothing the build read may be touched until then.
   */
  onRuntimePublicationParkRequest?: () => void;

  /**
   * Apply final compiler destination overrides for this private directory. This
   * does not sandbox arbitrary plugin, cache or external process writes.
   */
  isolateOutputsTo?: string;

  /**
   * API-owned destinations preserving separate declaration and bundle output.
   * Every specified path belongs to the API temporary lifetime. An absent
   * build-info override means the project has no incremental state to
   * relocate.
   */
  privateOutputDestinations?: {
    /** Private JavaScript directory, or null for a bundle-only layout. */
    outDir: string | null;

    /**
     * Private separate declaration directory; null keeps declarations beside
     * JS.
     */
    declarationDir: string | null;

    /** Private bundle filename; null retains per-source emission. */
    outFile: string | null;

    /** Explicit private incremental state when this project can produce it. */
    tsBuildInfoFile?: string;

    /** Separate recovery/check state, which is not an emitted API artifact. */
    diagnosticsTsBuildInfoFile?: string;
  };

  /**
   * Hand tsgo the `rootDir` it would otherwise infer, for a build whose
   * `outDir` this process injected rather than the project declaring it.
   *
   * Tsgo answers an inferred common source directory with TS5011 the moment an
   * `outDir` is in play, so injecting one turns a project that declares no
   * output at all — the `noEmit` check-only shape `tsgo`, `ttsc`, and `ttsc
   * --emit` all accept — into one that must configure the layout of output the
   * user never asked for and never sees.
   *
   * Without a declared rootDir, ordinary runtime output uses the native volume
   * root instead of adding the compiler's config-directory containment to a
   * check-only project. Composite projects retain their config root. This is
   * private output layout, not inference of source membership or physical alias
   * equivalence; emitted-source provenance remains authoritative.
   *
   * Without a runtime-selected privateEmitRootDir, ignored when the project
   * declares rootDir. A supplied runtime root already represents effective
   * declared/forwarded root policy and is replayed before user arguments.
   *
   * Never set for a user-supplied `--outDir`. That outDir is the user's own
   * request, and TS5011 is then tsgo's genuine answer to it.
   */
  pinInferredRootDir?: boolean;

  /**
   * Runtime-selected private output root, after the owning runtime has read
   * effective compiler options. Passed only with pinInferredRootDir; argv
   * replay still puts user assignments afterward. This internal layout value
   * retains the compiler input spelling, before physical resolution for served
   * output lookup. These roots share relative layout, not necessarily absolute
   * spelling. It introduces no public flag or replacement producer.
   */
  privateEmitRootDir?: string;

  /**
   * Ask a native plugin host's build or check, or a provenance-requiring
   * compiler run, to report the files of the Program it loaded, so a watch
   * cycle reads membership from the build instead of listing the whole Program
   * again (#1865). Only a watch owner sets it.
   */
  reportProgramFiles?: boolean;

  /**
   * The last whole list for this Program. Each watch drops it on invalidation
   * and supplies `mayJoin` to check whether the selection or edits could extend
   * a matching list (#3532, #3540). A refused nonempty list triggers an
   * independent counted listing.
   */
  lastProgramFile?: {
    files: readonly string[] | undefined;
    mayJoin?: (files: readonly string[]) => boolean;
  };

  /**
   * Hear each file that decides which compiler is selected, just before it is
   * read, absent ones included. Only a watch, which has to notice another
   * compiler later, sets it.
   */
  onCompilerInput?: (file: string) => void;

  /**
   * Allow the native driver used by an emitting watch transform host to leave
   * byte-identical regular outputs in place. Only the watch coordinator sets
   * this for a one-shot emit cycle; other builds and check commands clear the
   * corresponding child environment channel.
   */
  watchWriteIfChanged?: boolean;

  /**
   * Open the session's private emit state only for a direct compiler command
   * that accepts incremental flags. The watch discards it before a different
   * writer takes the outputs and releases the directory on disposal.
   */
  watchBuildInfoFile?: () => string | undefined;

  /**
   * Ask the watch's resident transform host for an emit. Undefined means that
   * no host answered and the one-shot build must run. A rejection fails the
   * build: a host that did not exit could still write outputs beside it. Only
   * the watch coordinator sets this; a runtime build ignores it, because its
   * proof belongs to the one run that emitted.
   */
  residentBuild?: (
    options: RunBuildOptions,
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
  ) => Promise<TtscBuildResult | undefined>;

  /**
   * The place of the file transform plan a resident host reads again for each
   * emit, so a host that serves several projects' chains stays resident
   * (samchon/ttsc#2427). The name stands for the chain: another chain needs
   * another host. Undefined means that no private place exists and the emit is
   * a one-shot build. Only the watch coordinator sets this.
   */
  residentPlanFile?: (name: `plan-${string}.json`) => string | undefined;

  /**
   * Ask the watch's resident compiler host for one run of the installed
   * compiler (samchon/ttsc#2601). The command is that of the process the host
   * stands for. Read its environment only to start a host. Undefined means that
   * no host answered and the process must run. A rejection fails the build, as
   * with `residentBuild`. Only the watch coordinator sets this.
   */
  residentCompile?: (
    command: {
      args: readonly string[];
      cwd: string;
      readonly env: NodeJS.ProcessEnv;
    },
    execution: ReturnType<typeof BuildExecution.resolveExecutionContext>,
  ) => Promise<
    | Pick<TtscBuildResult, "programFiles" | "status" | "stderr" | "stdout">
    | undefined
  >;

  /**
   * Whether what changed since the last emit may bring in a source that the
   * given files of its Program lack. The transform plan then lists the Program
   * before it lets the upstream compiler emit, whose own report comes after its
   * outputs (samchon/ttsc#2585). Only the watch coordinator sets this.
   */
  sourcesMayJoin?: (files: readonly string[]) => boolean;

  /**
   * Every file that changed since the last emit, when the watch certifies that
   * nothing else did. The transform plan then keeps its last answer about which
   * package owns each source. Only the watch coordinator sets this.
   */
  editedFiles?: readonly string[];

  /** Retire the host and private state before another writer can emit. */
  retireCompilerState?: () => void | Promise<void>;

  /** Join the resident transform before a compiler or one-shot host emits. */
  retireTransformHost?: () => void | Promise<void>;

  /** Include owner Go sources in the watch's plugin reload population. */
  onWorkspaceSources?: TtscPluginSourceInputsHandler;

  /**
   * Receives selected native-plugin source roots after the project resolves.
   * The watch launcher uses these roots to invalidate a sidecar when its Go
   * implementation changes between rebuilds. Asynchronous entries await a
   * returned promise; synchronous entries require a synchronous handler.
   */
  onWatchInputs?: TtscPluginSourceInputsHandler;

  /**
   * Receives the files that decided the plugin descriptors of this build, or
   * none when it loads no plugin. A changed one can select other plugins, so a
   * watch answers it with a build that loads them again (samchon/ttsc#3937). A
   * build whose descriptors failed reports the files that can repair them.
   */
  onDescriptorInputs?: TtscDescriptorInputsHandler;

  /**
   * Receives the reconciled project-rule filesystem dependency snapshot. Called
   * when this internal callback is supplied, normally by watch launchers;
   * ordinary calls without the callback do not probe the optional sidecar
   * command. Asynchronous entries await a returned promise before compilation;
   * synchronous entries require a synchronous handler.
   */
  onProjectInputs?: TtscProjectInputsHandler;

  /**
   * Request a source map of this kind in an emitting direct tsgo lane even when
   * the project configures none. Later forwarded map assignments can override
   * this default. Ttsx runtime builds use it to request a map to rewrite under
   * the source URL; `runtimeEmitProfile` decides the kind. Applied only to the
   * plain tsgo emit — never forwarded to a native plugin host, whose own emit
   * honours the project's `sourceMap` setting.
   */
  forceRuntimeSourceMap?: "inline" | "external";

  /** Retain an already selected project's lexical identity across API lanes. */
  resolvedProject?: ITtscParsedProjectConfig;

  /**
   * The compiler the caller already found for this project under the same
   * `binary` and environment. A run whose builds and program must share one
   * compiler looks it up once and passes it here (samchon/ttsc#2835).
   */
  resolvedCompiler?: ReturnType<typeof resolveTsgo>;

  /**
   * Open the run-private directory holding persisted check-phase incremental
   * state (`check.tsbuildinfo` and `lint-state.json`), passed to check hosts
   * declaring `checkIncrementalState`. The first call creates it; undefined
   * when it cannot be created.
   */
  runtimeIncrementalCheckDir?: () => string | undefined;

  /**
   * Enable upstream `--incremental true` into
   * `<isolateOutputsTo>/.ttsc.tsbuildinfo` for private runtime emits so
   * unchanged files skip semantic checking and output emission across
   * invocations.
   */
  runtimeIncrementalEmit?: boolean;

  /**
   * Lazily seed `isolateOutputsTo` with verified outputs and
   * `.ttsc.tsbuildinfo` from the previous stored or parked generation right
   * before entering an incremental emit phase.
   */
  runtimeIncrementalSeedEmit?: () =>
    | RuntimeIncrementalState.EmitSeed
    | undefined;

  /**
   * Lazily seed only a check-phase `.ttsc.tsbuildinfo` (without outputs) into
   * `isolateOutputsTo` when no verified prior emit exists yet.
   */
  runtimeIncrementalSeedCheckOnly?: () => boolean;
};
