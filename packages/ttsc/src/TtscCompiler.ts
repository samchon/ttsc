import fs from "node:fs";
import path from "node:path";

import { ResidentTransformLineage } from "./compiler/internal/ResidentTransformLineage";
import { ResidentTransformServeHosts } from "./compiler/internal/ResidentTransformServeHosts";
import { compileProjectInMemory } from "./compiler/internal/compileProjectInMemory";
import { resolveProjectConfig } from "./compiler/internal/project/resolveProjectConfig";
import { resolveBinary } from "./compiler/internal/resolveBinary";
import { SidecarEnvironment } from "./compiler/internal/sharedHost/SidecarEnvironment";
import { inheritedSidecarEnv } from "./compiler/internal/sharedHost/inheritedSidecarEnv";
import { transformProjectInMemory } from "./compiler/internal/transformProjectInMemory";
import { transformProjectInWorker } from "./compiler/internal/transformProjectInWorker";
import { CompilerContextSnapshot } from "./internal/CompilerContextSnapshot";
import {
  classifyException,
  normalizeError,
  runProject,
  runTransformation,
  toCompilerTransformation,
} from "./internal/CompilerResultAdapter";
import { type SafeCacheCleanupTarget } from "./internal/SafeCacheCleanupTarget";
import { cacheEntryExists } from "./internal/cacheEntryExists";
import { resolveSafeCacheCleanupTargets } from "./internal/resolveSafeCacheCleanupTargets";
import { SingleRootConfigPlacement } from "./launcher/internal/SingleRootConfigPlacement";
import { resolveRuntimeCleanTargets } from "./launcher/internal/runtime/resolveRuntimeCleanTargets";
import { withRuntimeDirectoryLock } from "./launcher/internal/runtime/withRuntimeDirectoryLock";
import { loadProjectPlugins } from "./plugin/internal/load/loadProjectPlugins";
import { SourceBuildCacheLayout } from "./plugin/internal/source/SourceBuildCacheLayout";
import { resolveCleanTargets } from "./plugin/internal/source/resolveCleanTargets";
import { resolveSourceBuildCachePaths } from "./plugin/internal/source/resolveSourceBuildCachePaths";
import type { ITtscCompilerContext } from "./structures/ITtscCompilerContext";
import type { ITtscCompilerResult } from "./structures/ITtscCompilerResult";
import type { ITtscCompilerTransformReuse } from "./structures/ITtscCompilerTransformReuse";
import type { ITtscCompilerTransformation } from "./structures/ITtscCompilerTransformation";

/**
 * The sections of each result a resident host named, which its next answer of
 * differences joins to. Weak, so a result the caller drops frees them.
 */
const LINEAGE = new WeakMap<
  ITtscCompilerTransformation,
  ResidentTransformLineage.IHeld
>();

/**
 * Programmatic compiler host for the `ttsc` TypeScript-Go pipeline.
 *
 * `TtscCompiler` is the root JavaScript API exported by the `ttsc` package. It
 * owns one selection policy: working-directory and project-config options,
 * native toolchain and environment overrides, a cache option and a plugin list.
 * Supplied options and plugin JSON conversion are captured by the constructor
 * and cannot be replaced per method call. Omitted defaults and relative path
 * resolution still depend on the invocation's process state, and discovery
 * observes the current filesystem.
 *
 * The class exposes only the operations that make sense for an embedded
 * compiler host:
 *
 * - {@link TtscCompiler.prepare}: build configured Go source plugins into the
 *   cache before a later compile.
 * - {@link TtscCompiler.clean}: remove the cache owned by this compiler context.
 * - {@link TtscCompiler.compile}: compile the configured project and return a
 *   structured result instead of terminal text.
 * - {@link TtscCompiler.transform}: transform the configured project and return an
 *   embed-style transformation result.
 * - {@link TtscCompiler.transformAsync}: the same transform on a worker thread,
 *   for hosts that keep serving other work meanwhile.
 *
 * Compile/transform failures use their structured envelopes; preparation and
 * cleanup instead return their path lists or throw. Worker execution moves
 * blocking transform work off-thread, while caller-side context setup, transfer
 * and result adaptation still consume calling-thread work.
 *
 * @evidence contracts/common.md#principled-implementation A constructor-owned project context fixes selectors and JSON plugin payloads while methods preserve compiler success/failure/exception distinctions; real source/native owners supply compilation rather than the class inferring validity from partial output.
 * @evidence contracts/common.md#clear-and-simple-design The public methods represent preparation, cleanup and compilation lifecycles; private helpers own context views, path bases and result adaptation, keeping selection policy stable across calls.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No caller or fixture is special-cased and no foreign compiler behavior is patched; compile/transform adapt native/plugin failures into results while prepare/clean propagate throws, preserving each operation's actual error contract.
 * @evidence contracts/common.md#meaningful-documentation Native class and method paragraphs describe project binding, captured JSON conversion, cache ownership and structured outcomes; documented members use visible separation following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native path APIs resolve explicit cwd/config/cache anchors, shared physical identity validates cleanup, and native environment-name lookup protects caller GOCACHE; unknown native case policy does not authorize merging missing case variants.
 * @evidence contracts/performance.md#efficient-algorithms Delegated compiler/loading/cleanup owners pay their native path, source, metadata and output work; context copying/transfer follows configured payload bytes. Result envelopes retain existing output maps rather than rescanning their files, while severity checks and fallback diagnostic formatting process diagnostic/stream data. Offloading does not remove caller setup, transfer or adaptation costs.
 * @evidence contracts/performance.md#reuse-equivalent-work The instance reuses its immutable constructor plugin serialization and downstream input-validated binary/descriptor caches; each compile still runs under current project inputs rather than reusing an unproved prior compilation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The instance retains constructor context bytes for its lifetime; captures/temporary outputs and workers keep their respective owners' release policies and limitations. Clean validates the complete candidate plan before deletion attempts, which can fail and leave partial reclamation rather than a guaranteed storage bound.
 */
export class TtscCompiler {
  private readonly context: ITtscCompilerContext;

  /**
   * Create a new compiler instance bound to the given project context.
   *
   * The context is defensively copied: mutations to the original object after
   * construction do not affect this instance. Omit `context` (or pass `{}`) to
   * inherit defaults from the running process when operations resolve them.
   *
   * Plugin JSON conversion, including custom `toJSON`, is captured once here.
   * Later operations preserve the original host selectors and use that captured
   * payload. Non-JSON-serializable plugin input fails during construction.
   */
  public constructor(context: ITtscCompilerContext = {}) {
    this.context = CompilerContextSnapshot.clone(context);
  }

  /**
   * Build every configured source plugin into the instance cache.
   *
   * This method loads the project plugin descriptors, resolves their
   * {@link ITtscPlugin.source} paths, and builds executable plugins or linked
   * hosts for those Go source packages in the ttsc cache. It is useful when a
   * host application wants to pay the lazy build cost before the first compile
   * call.
   *
   * `prepare()` is not a project check. It does not create a TypeScript-Go
   * Program, does not run diagnostics, and does not emit output files.
   *
   * @returns Compiled native plugin binary paths.
   * @evidence contracts/common.md#principled-implementation Loading descriptors under resolved project anchors and building declared source plugins returns the actual resulting native binaries; preparation does not claim project diagnostic validity.
   * @evidence contracts/common.md#clear-and-simple-design One operation creates a fresh context view and delegates descriptor loading/building to their owners, returning only the binary paths relevant to preparation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Plugin declarations are resolved through the actual loader and failures propagate; no expected binary path or fabricated successful build substitutes for compilation.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish lazy source preparation from a project check and describe its returned paths, with prose and tags separated.
   * @evidence contracts/portability.md#os-neutral-implementation Native cwd/config/cache bases are forwarded explicitly to the loader, which owns executable and path differences; this method adds no shell spelling or OS-specific installation path.
   * @evidence contracts/performance.md#efficient-algorithms Loading/building includes the loader's package resolution, descriptor evaluation, source/toolchain observations and admitted native builds; these costs follow their bytes/populations rather than one logical call. The returned N native paths are projected once, without a separate project check merely to form that list.
   * @evidence contracts/performance.md#reuse-equivalent-work Constructor JSON conversion and input-validated plugin build/descriptor caches are shared across operations; a changed source/toolchain input requires the owner's new build rather than assuming an existing path is valid.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A fresh operation context transfers to loading/building and its result paths transfer to the caller; cache artifacts remain with the cache owner until clean, with no new persistent preparation registry.
   */
  public prepare(): string[] {
    const execution = this.resolveProjectExecution();
    const context = this.compilerContext();
    // The descriptors and the builds see the compiler a compile would give them.
    const env = inheritedSidecarEnv(this.context.env, this.context.binary);
    const loaded = loadProjectPlugins({
      binary: resolveBinary({ env }) ?? "",
      cacheDir: this.resolvePluginCacheDir(),
      cwd: execution.cwd,
      entries: context.plugins,
      env,
      pluginConfigDir: this.context.pluginConfigDir,
      projectRoot: execution.projectRoot,
      tsconfig: execution.tsconfig,
    });
    return loaded.nativePlugins.map((plugin) => plugin.binary);
  }

  /**
   * Remove compiled cache artifacts for this compiler instance.
   *
   * Selects an explicit `cacheDir` as a whole. Otherwise removes the plugin
   * binary subdirectory, the descriptor, capability, and orphan-lowering
   * caches, the runtime directories of `ttsx` and `ttsc/register` runs whose
   * owners are provably gone (a run that may still be in progress keeps its
   * own), a safely identified ttsc-owned Go build cache (including an external
   * `TTSC_GO_CACHE_DIR`), and the two legacy project-local caches. A
   * user-provided `GOCACHE` is protected in both modes: overlapping or
   * uncertain deletion candidates are preserved. Every resolved deletion target
   * is validated before the first removal. The cache location comes from this
   * instance's `cacheDir` and environment (`TTSC_CACHE_DIR` /
   * `TTSC_GO_CACHE_DIR`), defaulting to
   * `<workspaceRoot>/node_modules/.cache/ttsc`. Any resolved cache target that
   * equals or contains the project, or names a filesystem root, is rejected
   * before any directory is removed.
   *
   * Default runtime selection uses the runtime-root lock and conservative owner
   * records. An explicit whole-cache selector is not filtered by runtime owner
   * liveness. Root discovery and metadata checks are sequential observations,
   * not a namespace snapshot: selected roots/physical parents must remain
   * stable while the operation uses its lock and deletion plan.
   *
   * @returns Cache directories that were removed.
   * @evidence contracts/common.md#principled-implementation Explicit and default ownership select different cache sets, and every candidate is validated before deletion; physical overlap preserves caller GOCACHE while roots and project-containing candidates fail closed.
   * @evidence contracts/common.md#clear-and-simple-design This public operation selects the project and optional runtime lock; cleanResolved owns the complete candidate plan and the shared cleanup helper owns deletion safety across API and CLI paths.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Cache ownership follows declared selectors and observed physical identities, not fixture-specific directories. Default runtime selection preserves live/unknown ownership; an explicit whole-cache selector has its documented separate deletion meaning.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs specify explicit/default ownership, external caller cache preservation, runtime liveness and validation-before-deletion so callers can assess destructive effects.
   * @evidence contracts/portability.md#os-neutral-implementation Native resolution and shared identity handle aliases and volume roots; canonical environment-name lookup reads caller GOCACHE on Windows, and unavailable case measurement does not assert case-variant identity.
   * @evidence contracts/performance.md#efficient-algorithms Default runtime existence, candidate discovery and optional runtime planning can repeat delegated workspace/root observations; their ancestor/manifest/layout work is not constant projection. Complete-set identity/protection validation then precedes removal. Runtime owner scans, lock attempts and recursive deletion add their path/record/entry costs, without rebuilding plugin outputs to decide cleanup.
   *
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Cleanup and runtime liveness are mutable deletion effects; cached deletion plans cannot authorize a later filesystem generation.
   *
   * @evidence contracts/performance.md#bound-retention-and-release-resources The default runtime-plan branch holds its selected root's lock through resolution/deletion and delegates finally release, including the lock owner's unbounded peer-handle retirement limitation. Stable root discovery and namespace identity are required across sequential observations; the explicit whole-cache branch is not runtime-liveness filtered. Partial native rm failures are observable, not rolled back, and no storage ceiling is established.
   */
  public clean(): string[] {
    const projectRoot = this.resolveCleanProjectRoot();
    const legacyTargets = [
      path.join(projectRoot, "node_modules", ".ttsc"),
      path.join(projectRoot, ".ttsc"),
      // ttsx keeps single-root configs below the project's config whatever the
      // cache directory is.
      ...SingleRootConfigPlacement.cleanTargets(projectRoot),
    ];
    const explicitCacheDir = this.resolveCacheDir();
    if (explicitCacheDir === undefined) {
      const runtimeRoot = path.join(
        resolveSourceBuildCachePaths(
          projectRoot,
          this.resolvePluginCacheDir(),
          this.resolveEffectiveEnv(),
        ).root,
        SourceBuildCacheLayout.RUNTIME_CACHE_DIRNAME,
      );
      if (cacheEntryExists(runtimeRoot)) {
        return withRuntimeDirectoryLock(runtimeRoot, (sustain) => {
          sustain();
          return this.cleanResolved(
            projectRoot,
            legacyTargets,
            explicitCacheDir,
            true,
          );
        });
      }
    }
    return this.cleanResolved(
      projectRoot,
      legacyTargets,
      explicitCacheDir,
      false,
    );
  }

  /** Resolve the deletion set after the runtime directory lock is held. */
  private cleanResolved(
    projectRoot: string,
    legacyTargets: string[],
    explicitCacheDir: string | undefined,
    includeRuntime: boolean,
  ): string[] {
    let targets: string[];
    if (explicitCacheDir !== undefined) {
      // An explicit constructor `cacheDir` names the cache directory for this
      // instance — exactly like `ttsc clean --cache-dir X` on the CLI — so
      // select it as a whole plus the legacy project-local caches, subject to
      // the caller-owned GOCACHE protection applied below. This keeps
      // the programmatic and CLI clean contracts identical for an explicit
      // cache dir.
      targets = [explicitCacheDir, ...legacyTargets];
    } else {
      // Default / `context.env.TTSC_CACHE_DIR`: resolve the cache root and the Go
      // build cache (`TTSC_GO_CACHE_DIR`) from this instance's effective
      // environment, using the same native-name layer precedence as
      // prepare()/compile()/transform(), then remove only the
      // ttsc-owned subdirectories, so a possibly-shared root is never deleted and
      // a user-provided `GOCACHE` is never touched. Using the effective env (not
      // ambient `process.env`) makes clean() remove exactly the artifacts this
      // instance owns, including a `TTSC_GO_CACHE_DIR` supplied only in
      // `context.env`.
      const env = this.resolveEffectiveEnv();
      targets = [
        ...resolveCleanTargets(projectRoot, this.resolvePluginCacheDir(), env),
        ...SingleRootConfigPlacement.cleanTargets(projectRoot),
        // The runtime directories of runs no process still owns.
        ...(includeRuntime
          ? resolveRuntimeCleanTargets(
              resolveSourceBuildCachePaths(
                projectRoot,
                this.resolvePluginCacheDir(),
                env,
              ).root,
            ).targets
          : []),
      ];
    }
    // Validate the complete deletion set before removing the first directory.
    // This includes an environment-selected TTSC_GO_CACHE_DIR and project-local
    // legacy locations, not only an explicit constructor cacheDir.
    const providedGoCache = SidecarEnvironment.read(
      this.resolveEffectiveEnv(),
      "GOCACHE",
    )?.trim();
    const safeTargets = resolveSafeCacheCleanupTargets(
      projectRoot,
      targets,
      {},
      providedGoCache && providedGoCache !== "off"
        ? [path.resolve(projectRoot, providedGoCache)]
        : [],
    );
    return removeExistingDirectories(safeTargets);
  }

  /**
   * Compile the configured project.
   *
   * The public API does not write emitted files into the caller's project tree.
   * For projects without plugins, ttsc uses its native TypeScript-Go host's
   * `WriteFile` callback to capture output in memory. For projects with native
   * plugins, ttsc runs the plugin pipeline against a temporary output
   * directory, reads the generated text artifacts, and removes the temporary
   * directory before returning.
   *
   * The result uses an `embed-typescript`-style discriminated union: `success`
   * for clean compiles, `failure` for compiler diagnostics or plugin failures
   * that reached the build pipeline, and `exception` for host failures during
   * preparation, execution, response decoding, output capture or cleanup.
   *
   * @returns Structured compilation result containing diagnostics or output.
   * @evidence contracts/common.md#principled-implementation Native status and error diagnostics jointly determine success versus failure; unexpected host exceptions remain a separate envelope, and emitted files come from the actual compiler pipeline.
   * @evidence contracts/common.md#clear-and-simple-design The public method supplies an owned context to the compiler and delegates outcome adaptation to runProject, avoiding a second compile-specific selection policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Captured output never substitutes for a successful status or absence of error diagnostics; real host exceptions are exposed rather than patched into expected results.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain in-memory output ownership, plugin temporary output and the three result states, with a separate acknowledgment block.
   * @evidence contracts/portability.md#os-neutral-implementation Native compiler and plugin owners receive explicit context path/environment inputs; their supported spawning and temporary-output boundaries isolate platform representation rather than shell concatenation here.
   * @evidence contracts/performance.md#efficient-algorithms One compile pipeline pays delegated source/native/output-capture costs. This adapter retains the existing output map, checks diagnostic severity and may format a process fallback diagnostic; context copies and diagnostic/stream text add their own costs, without a second project traversal just to form the envelope.
   * @evidence contracts/performance.md#reuse-equivalent-work Immutable plugin serialization and downstream validated source/descriptor caches are reused, while project compilation is repeated because source and filesystem inputs can change between calls.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous pipeline owns child captures and temporary output cleanup; returned output bytes and diagnostics transfer to the caller, and this method retains no historical results.
   */
  public compile(): ITtscCompilerResult {
    return runProject(() => compileProjectInMemory(this.compilerContext()));
  }

  /**
   * Transform the configured project and return TypeScript text by file path.
   *
   * This is the source-to-source API for plugin authors. It must not return
   * JavaScript emit or declaration files; those artifacts belong to
   * {@link TtscCompiler.compile}. Optional source maps describe transformed
   * TypeScript back to its input. A transform native source is expected to
   * write JSON shaped as `{ "typescript": { "src/file.ts": "..." } }` to
   * stdout. When no transform native source is configured, ttsc returns the
   * TypeScript files loaded by the TypeScript-Go Program together with normal
   * diagnostics.
   *
   * The returned shape mirrors `embed-typescript`'s transformation API:
   * `success` and `failure` carry a `typescript` map, while unexpected host
   * errors return `exception`.
   *
   * @returns Transformation result containing TypeScript text or diagnostics.
   * @evidence contracts/common.md#principled-implementation The transform owner returns source-language text and diagnostics, and outcome adaptation uses real status/error severity; host failures remain exceptions rather than absent transformed files.
   * @evidence contracts/common.md#clear-and-simple-design The method supplies the same context policy as compile and delegates source transformation plus its distinct envelope to their owning helpers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No emitted JavaScript is mislabeled as TypeScript and no consumer-specific output substitutes for native transformation; supported plugin/no-plugin lanes preserve actual diagnostics.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish source transformation from emit and describe plugin JSON, no-plugin behavior and the result states, visibly separate from tags.
   * @evidence contracts/portability.md#os-neutral-implementation Native path and environment inputs remain context data passed to the transform owner; this adapter adds no platform shell or filename convention.
   * @evidence contracts/performance.md#efficient-algorithms One transform pays delegated source/native/capture costs. The envelope retains existing text/advisory maps and examines diagnostic severity or process fallback text; context/payload work remains with its actual owners, without a second compiler pass to shape the result.
   * @evidence contracts/performance.md#reuse-equivalent-work Constructor plugin payload and validated downstream compilation artifacts are reusable; transformed source results are not retained across mutable project inputs without proof.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Synchronous native captures and temporary project outputs belong to the transform owner; returned source text belongs to the caller and the compiler instance stores no result history.
   */
  public transform(): ITtscCompilerTransformation {
    return runTransformation(() =>
      transformProjectInMemory(this.compilerContext()),
    );
  }

  /**
   * {@link TtscCompiler.transform} with blocking transform execution offloaded.
   *
   * Returns the same envelope with the same failure semantics, and the same
   * descriptor-resilient launches. The whole transform, plugin loading
   * included, runs on a worker thread. Calling-thread context copying, request
   * transfer and result adaptation still perform work; this is not a guarantee
   * that the event loop stays free throughout. The worker adopts `process.env`
   * as it is at the call: a host that scopes process-global state such as
   * `TEMP` around the call covers the whole transform, and nothing that changes
   * the environment afterward reaches it. Idle workers are pooled so plugin
   * loading's in-process caches stay warm, and never keep the process alive.
   * The pool bounds idle workers by reported host parallelism; active requests
   * have no implicit concurrency cap or deadline.
   *
   * A transform host that declares `residentTransform`, as ttsc's linked
   * utility host does, answers repeated generations of an otherwise identical
   * invocation from one resident `transform-serve` process, which keeps the
   * previous generation's unchanged parsed files and diagnostics. Its answer is
   * the `transform` command's own; a busy or failed host runs the command
   * instead.
   *
   * With `reuse`, the caller names a result this compiler returned and the
   * files changed since. A resident host that still holds that result and can
   * follow the certificate updates its Program by those files and answers with
   * what differs; the returned result is joined to the named one and equals the
   * whole answer. Any compiler can name a result another one returned: a host
   * that does not hold it answers in full. `reuse.lease` keeps the hosts this
   * call reaches past their idle time until {@link TtscCompiler.release}.
   *
   * @param reuse The held result and the change certificate since it.
   * @returns Transformation result containing TypeScript text or diagnostics.
   * @evidence contracts/common.md#principled-implementation The worker executes the same synchronous transform under the invocation environment; separate selector/payload transfer preserves constructor JSON conversion, and success/failure/exception adaptation matches the synchronous API.
   * @evidence contracts/common.md#clear-and-simple-design The method owns only asynchronous outcome adaptation; the worker owner handles exclusive checkout, environment adoption and terminal settlement while the snapshot owner handles transport-safe plugin meaning.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported workers offload transform execution instead of patching caller globals; caller-side setup/transfer/adaptation remains, and failures become the actual exception envelope.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain whole-transform offloading, invocation environment isolation, warm reuse and active/idle limits following the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Worker-owned native paths and canonical environment-name merging preserve platform authority; JSON plugin payload travels separately from structured-cloned host selectors, avoiding unsupported function cloning.
   * @evidence contracts/performance.md#efficient-algorithms One transform runs on one checked-out worker, with delegated source/native costs. Context copying, environment merge, encoding/structured transfer and response cloning follow payload bytes on their owning threads; result envelopes retain returned maps and inspect diagnostics rather than recompiling or rescanning all returned text.
   * @evidence contracts/performance.md#reuse-equivalent-work Warm workers retain validated loader caches and the constructor's captured JSON is reused; every invocation adopts its own environment, and a named previous result lets the resident host update its Program by the certified files and send only what differs.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The worker owner releases exclusive listeners on terminal settlement, retires failed/excess workers and bounds idle retention by CPU budget; active requests and their data scale with concurrency and have no implicit deadline. Joined sections are held in a weak map per returned result, and leases last until release.
   */
  public async transformAsync(
    reuse?: ITtscCompilerTransformReuse,
  ): Promise<ITtscCompilerTransformation> {
    try {
      const held =
        reuse === undefined ? undefined : LINEAGE.get(reuse.previous);
      const { generation, ...output } = await transformProjectInWorker(
        this.compilerContext(),
        reuse === undefined
          ? undefined
          : {
              ...(held !== undefined
                ? { generation: held.generation }
                : reuse.programGeneration === undefined
                  ? {}
                  : { programGeneration: reuse.programGeneration }),
              ...(reuse.changed === undefined
                ? {}
                : { changed: reuse.changed }),
              ...(reuse.complete === undefined
                ? {}
                : { complete: reuse.complete }),
              ...(reuse.invalidate === undefined
                ? {}
                : { invalidate: reuse.invalidate }),
              ...(reuse.lease === undefined ? {} : { lease: reuse.lease }),
            },
      );
      const whole = ResidentTransformLineage.join(output, held);
      const result = toCompilerTransformation(whole);
      if (generation !== undefined && result.type === "success") {
        LINEAGE.set(result, ResidentTransformLineage.hold(generation, whole));
      }
      return result;
    } catch (error) {
      return {
        error: normalizeError(error),
        kind: classifyException(error),
        type: "exception",
      };
    }
  }

  /**
   * End the lease `transformAsync` took for `owner` with `reuse.lease`. An
   * owner holds one resident host, the one its latest call reached: a call that
   * reaches another, such as after a rebuilt plugin, moves the lease. The
   * released host then retires after the idle time unless another owner still
   * holds it, such as an overlapping dev-server instance.
   *
   * @param owner The object given as `reuse.lease`.
   * @evidence contracts/common.md#principled-implementation Only the owner's lease ends.
   * @evidence contracts/common.md#clear-and-simple-design The host registry owns the bookkeeping.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A released host is not stopped at once; it keeps the idle time.
   * @evidence contracts/common.md#meaningful-documentation The summary states the effect on shared hosts.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No process or path operation happens here.
   * @evidence contracts/performance.md#efficient-algorithms Constant work.
   * @evidence contracts/performance.md#reuse-equivalent-work A released host can still answer during its idle time.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Ends the retention a lease added.
   */
  public static release(owner: object): void {
    ResidentTransformServeHosts.release(owner);
  }

  /**
   * Open a shared native transform session before forking bundler workers. The
   * supplied directory belongs to this user and holds the Unix socket.
   *
   * @evidence contracts/common.md#principled-implementation Workers reach the initiating process's registry through their inherited connection details.
   * @evidence contracts/common.md#clear-and-simple-design The registry owns transport and admission.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The same host eligibility and invocation checks apply to worker requests.
   * @evidence contracts/common.md#meaningful-documentation The caller supplies private storage before worker launch.
   * @evidence contracts/portability.md#os-neutral-implementation The registry selects the platform transport.
   * @evidence contracts/performance.md#efficient-algorithms Only initial setup creates a listener.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated calls preserve the current session.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The unreferenced listener closes on process exit or registry disposal.
   */
  public static openTransformPool(directory: string): void {
    ResidentTransformServeHosts.openPool(directory);
  }

  /**
   * Return the native generation for publication alongside a verified result. A
   * peer may certify edits against it but must request a complete answer.
   *
   * @evidence contracts/common.md#principled-implementation Only a successful result named by its host has a generation.
   * @evidence contracts/common.md#clear-and-simple-design One lookup returns the opaque name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing lineage stays absent.
   * @evidence contracts/common.md#meaningful-documentation The summary describes how peers may use the name.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No paths or environment inputs are involved.
   * @evidence contracts/performance.md#efficient-algorithms The weak map lookup takes constant expected time.
   * @evidence contracts/performance.md#reuse-equivalent-work A peer can advance the same native Program.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Reading the name retains no result.
   */
  public static transformGeneration(
    result: ITtscCompilerTransformation,
  ): string | undefined {
    return LINEAGE.get(result)?.generation;
  }

  private compilerContext(): ITtscCompilerContext {
    return {
      ...CompilerContextSnapshot.clone(this.context),
      cacheDir: this.resolveCacheDir(),
    };
  }

  private resolveProjectExecution(): {
    cwd: string;
    projectRoot: string;
    tsconfig: string;
  } {
    const cwd = this.resolveCwd();
    const tsconfig = resolveProjectConfig({
      cwd,
      tsconfig: this.context.tsconfig,
    });
    return {
      cwd,
      projectRoot: this.context.projectRoot
        ? path.resolve(cwd, this.context.projectRoot)
        : path.dirname(tsconfig),
      tsconfig,
    };
  }

  private resolveCleanProjectRoot(): string {
    try {
      return this.resolveProjectExecution().projectRoot;
    } catch (error) {
      if (this.context.tsconfig) {
        throw error;
      }
      return this.resolveCwd();
    }
  }

  private resolveCwd(): string {
    return path.resolve(this.context.cwd ?? process.cwd());
  }

  private resolveCacheDir(): string | undefined {
    if (!this.context.cacheDir) {
      return undefined;
    }
    return path.isAbsolute(this.context.cacheDir)
      ? this.context.cacheDir
      : path.resolve(this.resolveCwd(), this.context.cacheDir);
  }

  private resolvePluginCacheDir(): string | undefined {
    return (
      this.resolveCacheDir() ??
      SidecarEnvironment.read(this.context.env, "TTSC_CACHE_DIR")
    );
  }

  /**
   * The effective environment for this instance's source-plugin builds and
   * clean targets: `context.env` merged over `process.env`, matching the
   * documented {@link ITtscCompilerContext.env} contract that child compiler,
   * native-plugin, native-host, and isolated descriptor processes already
   * receive. Returned as a fresh object so callers never mutate the shared
   * `process.env`. Native environment-name identity is applied while inherited
   * and constructor layers remain distinct, so Windows aliases cannot defeat
   * constructor authority and POSIX spellings stay independent.
   */
  private resolveEffectiveEnv(): NodeJS.ProcessEnv {
    return SidecarEnvironment.merge(process.env, this.context.env);
  }
}

function removeExistingDirectories(
  directories: readonly SafeCacheCleanupTarget[],
): string[] {
  const removed: string[] = [];
  const visited = new Set<string>();
  for (const directory of directories) {
    if (visited.has(directory.path)) continue;
    visited.add(directory.path);
    if (!directory.exists || !cacheEntryExists(directory.path)) {
      continue;
    }
    fs.rmSync(directory.path, { recursive: true, force: true });
    removed.push(directory.requestedPath);
  }
  return removed;
}
