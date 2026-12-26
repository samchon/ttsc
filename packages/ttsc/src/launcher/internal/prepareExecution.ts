import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { EmitOwnershipIndex } from "../../compiler/internal/EmitOwnershipIndex";
import { RuntimeBuildCache } from "../../compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../compiler/internal/build/RuntimeEmitBundle";
import { privateRuntimeRootDir } from "../../compiler/internal/build/privateRuntimeRootDir";
import { runBuild } from "../../compiler/internal/build/runBuild";
import { projectConsumerRoots } from "../../compiler/internal/project/projectConsumerRoots";
import { readProjectConfig } from "../../compiler/internal/project/readProjectConfig";
import { resolveOwningProjectConfig } from "../../compiler/internal/project/resolveOwningProjectConfig";
import { readEffectiveCompilerOptions } from "../../compiler/internal/readEffectiveCompilerOptions";
import { resolveTsgo } from "../../compiler/internal/resolveTsgo";
import { SidecarEnvironment } from "../../compiler/internal/sharedHost/SidecarEnvironment";
import { OwnedSynchronousProcess } from "../../internal/OwnedSynchronousProcess";
import { RuntimeTrash } from "../../internal/RuntimeTrash";
import { createFilesystemPathIdentityContext } from "../../internal/pathIdentity/createFilesystemPathIdentityContext";
import { systemTempOutsideProject } from "../../internal/systemTempOutsideProject";
import { PluginContentIdentities } from "../../plugin/internal/source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../../plugin/internal/source/SourceBuildCacheLayout";
import { resolveSourceBuildCachePaths } from "../../plugin/internal/source/resolveSourceBuildCachePaths";
import type { TtscCommonOptions } from "../../structures/internal/TtscCommonOptions";
import { assertTtsxNoWatch } from "./assertTtsxNoWatch";
import { buildSingleRootProject } from "./buildSingleRootProject";
import { resolveCacheDir } from "./resolveCacheDir";
import { type OwningModuleOptions } from "./runtime/OwningModuleOptions";
import { ProcessOwnedDirectory } from "./runtime/ProcessOwnedDirectory";
import { RuntimeEmitProvenance } from "./runtime/RuntimeEmitProvenance";
import { RuntimeFilesystem } from "./runtime/RuntimeFilesystem";
import { claimRuntimeProjectDirectory } from "./runtime/claimRuntimeProjectDirectory";
import { collectSystemRuntimeCaches } from "./runtime/collectSystemRuntimeCaches";
import { runtimeRunKey } from "./runtime/runtimeRunKey";
import { pinSystemRuntimeCachePath } from "./runtime/systemRuntimeCachePath";
import { systemRuntimeRunCanChange } from "./runtime/systemRuntimeRunCanChange";
import { systemRuntimeRunTree } from "./runtime/systemRuntimeRunTree";
import { withRuntimeDirectoryLock } from "./runtime/withRuntimeDirectoryLock";
import { runtimeCompilerArgs } from "./runtimeCompilerArgs";
import { runtimeEmitProfile } from "./runtimeEmitProfile";

/**
 * Build the owning project and locate the JavaScript emitted from the requested
 * entry for `ttsx`. An entry excluded from that project receives a checked
 * single-entry build inheriting its compiler settings.
 *
 * Discovery uses the caller's spelling while emit ownership uses filesystem
 * identity. The result transfers the process-owned runtime directory to the
 * caller for execution and cleanup. After context creation returns, preparation
 * failure releases deferred build admissions and attempts directory removal.
 * Native lock or cleanup failure can prevent release. Context construction owns
 * its acquisition failures. Successful execution must release the transferred
 * directory through the runtime directory protocol.
 *
 * Source ownership comes from the completed compiler's output-to-source record;
 * a producer without that record is unsupported for checked execution. An
 * observed empty output inventory selects the checked single-entry build and
 * supplies no authority to execute output from the empty project.
 *
 * @evidence contracts/common.md#principled-implementation Project discovery retains the requested lexical anchor; validated compiler provenance, not a stem or source-map inference, supplies EmitOwnershipIndex with actual output ownership. An observed empty JavaScript inventory or proven excluded entry selects the checked single-root build, which must supply its own ledger before execution.
 * @evidence contracts/common.md#clear-and-simple-design Context creation, project compilation, entry fallback and output selection have distinct helpers. After a context returns, one failure boundary attempts cleanup without replacing the original error; construction owns earlier acquisition failures.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing or malformed provenance cannot authorize emitted bytes. An empty inventoried build serves nothing and selects the excluded-entry build, which inherits actual project settings and proves its own output rather than stripping source or fabricating an empty ledger.
 * @evidence contracts/common.md#meaningful-documentation Separate native paragraphs explain discovery, cleanup and mandatory producer provenance; result members distinguish relative output-list paths from absolute output-to-source records without property acknowledgments.
 * @evidence contracts/portability.md#os-neutral-implementation Native path/identity helpers preserve lexical discovery separately from best-effort native source/cache coordinates. Cooperating directory locks serialize ownership mutations without pinning filesystem objects; the private output layout encodes distinct volume roots through native path operations rather than shell commands, and creates no link to or copy of a user file.
 * @evidence contracts/performance.md#efficient-algorithms Delegated config discovery, effective-options preparation and compilation precede native output inventory and provenance-shape inspection. Each nonempty entry lookup builds an EmitOwnershipIndex with record/path/identity costs; an empty inventory or unowned entry selects the additional checked build. No user file is linked or copied into the private layout, so preparation adds no per-entry work over the project's own directories.
 * @evidence contracts/performance.md#reuse-equivalent-work A context retains the accepted producer record and output inventory for lookup and transfer, without synthesizing ownership or re-reading producer observations. Lookup indexes are constructed per lookup. One original-request reader serves source-root selection, the profile and argument lowering within this context; changed lowered arguments and completed-emit provenance keep their separate observations. Checked fallback shares its own overlay reader within that build and then replaces the generation; the context keeps the profile of its first reader.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most two deferred publications and the selected emit transfer with the run. An excluded entry releases the project bundle first. Failure releases the active bundle and publications before guarded directory removal. Native cleanup failures can retain storage.
 */
export function prepareExecution(
  entryFile: string,
  options: TtscCommonOptions & {
    /** Explicit runtime/plugin cache path relative to the invocation directory. */
    cacheDir?: string;

    /** Explicit project config; absence discovers the entry's owning project. */
    project?: string;

    /** Internal cache key for more than one checked entry in this process. */
    runtimeCacheKey?: string;

    /** False bypasses persistent project emits while keeping normal execution. */
    runtimeCache?: boolean;

    /**
     * Leave each fresh runtime build to be parked when the run's directory
     * goes, instead of returning its publication for the caller to advance
     * while the program runs. A host that runs the program in its own process
     * advances nothing meanwhile, and a publication it held would keep every
     * other run needing the same build waiting until that host exits. A build
     * saved for parking releases its admission at once, and one a run already
     * waits for is stored before the program starts.
     */
    parkRuntimeBuilds?: true;

    /**
     * Told just before the entry project, or the entry alone, compiles because
     * no stored build answers it. A caller starts work that runs beside that
     * compile here, so a run with nothing to compile starts none of it.
     */
    onCompile?: () => void;

    /**
     * Called once the run directory exists, before the entry project builds, so
     * the caller can prepare the work `onCompile` starts.
     */
    onRuntimeDirectory?: (run: {
      /** The compiler every build of this run uses. */
      compiler: string;
      /** The entry in the physical spelling the runtime loads it by. */
      entry: string;
      /** The run's own directory. */
      processDir: string;
      /** The resolved runtime cache coordinate. */
      cacheDir: string;
      /** Current project-boundary guard for a system cache run. */
      canChangeRuntimeRun?: (directory: string) => boolean;
      /** Consumer roots shared with the runtime child and prebuild workers. */
      systemProjectRoots?: readonly string[];
      /** The runtime build store, when the persistent cache is on. */
      runtimeBuildCacheDir?: string;
      /** The orphan lowering store, whose parent is the run's cache root. */
      orphanCacheDir: string;
      /** The entry project's config and root. */
      tsconfig: string;
      projectRoot: string;
    }) => void;
  } = {},
): {
  /** The compiler that built the run, which its program's own builds use too. */
  compiler: string;

  /** Claimed runtime generation whose cleanup ownership transfers to the caller. */
  cleanupDir: string;

  /** Native directory coordinate containing this preparation's emitted output. */
  emitDir: string;

  /** Emitted JavaScript file owned by the requested source entry. */
  entryFile: string;

  /** Resolved cache coordinate whose cooperative lock serializes run and clean. */
  runtimeCacheDir: string;

  /** Current project-boundary guard for a system cache run. */
  canChangeRuntimeRun?: (directory: string) => boolean;
  /** Consumer roots shared with the runtime child and prebuild workers. */
  systemProjectRoots?: readonly string[];

  /** Resolved directory coordinate holding the run when `project` is a link. */
  runtimeRunsDir: string;

  /** The build's record of its outputs, relative to `emitDir`. */
  outputs: readonly string[];

  /** True only for an admitted run-owned bundle rather than physical outputs. */
  bundledOutputs?: true;

  /** Compiler-observed absolute output paths and their contributing sources. */
  emittedSources: Readonly<Record<string, readonly string[]>>;

  /** Output-specific observed proof failures, without an ownership guarantee. */
  emittedSourceProofFailures?: Readonly<Record<string, string>>;

  /** Physical source-entry spelling used for emit ownership and Node loading. */
  entrySource: string;

  /** Selected config whose compiler and plugin policy produced the output. */
  tsconfig: string;

  /** Effective project module settings used to classify emitted runtime files. */
  moduleOptions: OwningModuleOptions;

  /**
   * The publications of the builds that compiled, in the order they ran, when
   * the runtime cache is on: the project build's, then an entry build's. The
   * caller advances them one after another while the program runs and parks the
   * rest before the run's output directory goes.
   */
  publications: readonly RuntimeBuildCache.Publication[];

  /** The runtime build store, whose retired parked builds a run deletes. */
  runtimeBuildCacheDir?: string;

  /** Where the run keeps its lowered orphan sources, under its cache root. */
  orphanCacheDir: string;

  /** Owning project's physical directory. */
  projectRoot: string;

  /** Physical source root whose relative paths are mirrored in the runtime emit. */
  rootDir: string;
} {
  // Two paths, because two different questions are being asked.
  //
  // *Which project compiles this?* is answered from the path the user named.
  // Project discovery walks up from it, so resolving a symlinked entry first
  // would start that walk in the target's tree — finding another project's
  // tsconfig, or none at all.
  //
  // *Where does the compiler put the output, and what does the runtime load?*
  // is answered from the physical path, because that is the spelling Node
  // forces. See `resolveEntrySpelling`.
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const entry = resolveEntrySpelling(cwd, entryFile);
  const context = createProjectContext(
    cwd,
    path.resolve(cwd, entryFile),
    options,
  );
  try {
    // Looked up once, so the builds, the prebuild workers and the program of
    // this run share one compiler even while an installation replaces it.
    const compiler = resolveTsgo({
      binary: options.binary,
      cwd: context.root,
      env: SidecarEnvironment.merge(process.env, options.env),
    });
    context.compiler = compiler;
    options.onRuntimeDirectory?.({
      compiler: compiler.binary,
      entry,
      processDir: context.processDir,
      cacheDir: context.cacheDir,
      canChangeRuntimeRun: context.canChangeRuntimeRun,
      systemProjectRoots: context.systemProjectRoots,
      runtimeBuildCacheDir: context.runtimeBuildCacheDir,
      orphanCacheDir: context.orphanCacheDir,
      tsconfig: context.tsconfig,
      projectRoot: context.root,
    });
    const emittedEntry = buildForEntry(context, options, entry);
    if (emittedEntry === null) {
      throw new Error(`ttsx: emitted entry not found for ${entryFile}`);
    }
    return {
      compiler: compiler.binary,
      cleanupDir: context.processDir,
      emitDir: context.emitDir,
      entryFile: emittedEntry,
      runtimeCacheDir: context.cacheDir,
      canChangeRuntimeRun: context.canChangeRuntimeRun,
      systemProjectRoots: context.systemProjectRoots,
      runtimeRunsDir: path.dirname(context.processDir),
      entrySource: entry,
      tsconfig: context.tsconfig,
      outputs: context.outputs,
      bundledOutputs: context.bundledOutputs,
      emittedSources: executionProvenance(context),
      emittedSourceProofFailures: context.emittedSourceProofFailures,
      moduleOptions: context.moduleOptions,
      orphanCacheDir: context.orphanCacheDir,
      publications: context.publications,
      runtimeBuildCacheDir: context.runtimeBuildCacheDir,
      projectRoot: context.root,
      rootDir: context.runtimeRootDir,
    };
  } catch (error) {
    // A project build can already hold admission when the entry build or
    // ownership check fails. No caller will receive these handles (#3239).
    prepareExecution.abandon({
      cleanupDir: context.processDir,
      emitDir: context.emitDir,
      publications: context.publications,
      runtimeCacheDir: context.cacheDir,
      canChangeRuntimeRun: context.canChangeRuntimeRun,
      systemProjectRoots: context.systemProjectRoots,
    });
    throw error;
  }
}

/**
 * Cleanup for a run its host cannot hand to a program.
 *
 * @evidence contracts/common.md#principled-implementation Failure before return and failure publishing a registered root both leave an unpublished preparation.
 * @evidence contracts/common.md#clear-and-simple-design The operation that acquires the run also owns the rollback protocol.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Both cases use the same ownership checks.
 * @evidence contracts/common.md#meaningful-documentation The caller hands off either a usable preparation or its cleanup.
 * @evidence contracts/portability.md#os-neutral-implementation Disposal uses the directory pinned at acquisition.
 * @evidence contracts/performance.md#efficient-algorithms Cleanup visits the run being discarded.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Cleanup is an effect on a private run.
 * @evidence contracts/performance.md#bound-retention-and-release-resources No directory or worker is stored by the namespace.
 */
export namespace prepareExecution {
  /**
   * Give up an unpublished preparation, including a failed manifest write. The
   * caller retains the error and owns any workers it started.
   *
   * @evidence contracts/common.md#principled-implementation No consumer received the emit. Its index and admissions can go even if a worker still holds the directory.
   * @evidence contracts/common.md#clear-and-simple-design Preparation and registration use the same rollback before transferring ownership to a program.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Directory removal still checks ownership, the system cache boundary and the protected tree.
   * @evidence contracts/common.md#meaningful-documentation The summary states when rollback applies and who owns workers.
   * @evidence contracts/portability.md#os-neutral-implementation Release the pinned physical emit before attempting native moves or deletion.
   * @evidence contracts/performance.md#efficient-algorithms Release only this emit's readers and at most two publications. The guarded cleanup can inspect the whole run.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each failed run owns a different directory.
   * @evidence contracts/performance.md#bound-retention-and-release-resources No abandoned index survives. A protected or busy directory can remain for a later sweep.
   */
  export function abandon(
    run: Pick<
      ReturnType<typeof prepareExecution>,
      | "cleanupDir"
      | "emitDir"
      | "publications"
      | "runtimeCacheDir"
      | "canChangeRuntimeRun"
      | "systemProjectRoots"
    >,
  ): void {
    RuntimeEmitBundle.release(run.emitDir);
    for (const publication of run.publications) publication.abandon();
    removeRuntimeOutput(
      run.cleanupDir,
      run.runtimeCacheDir,
      run.canChangeRuntimeRun,
      run.systemProjectRoots,
    );
  }
}

/**
 * Emit directory of the entry-only fallback build, a sibling of the virtual
 * layout's volume-label directories so it can never collide with a mirrored
 * project path.
 */
const ENTRY_PROJECT_EMIT_DIR = "entry-project";

/**
 * The JavaScript this build proves it emitted from `entry`, or `null` when its
 * complete provenance excludes that source. Missing, incomplete or ambiguous
 * ownership throws instead of being treated as an excluded entry.
 *
 * Only an output proven to come from the entry itself counts. A
 * `scripts/index.ts` outside `include` shares its name with the `src/index.js`
 * the project build emitted, and taking that output would run the wrong program
 * instead of compiling the requested one.
 */
function emittedEntryOf(
  context: ReturnType<typeof createProjectContext>,
  entry: string,
): string | null {
  // A completed, inventoried build with no JavaScript cannot own this entry.
  // This selects another checked build; it grants no authority to serve bytes.
  if (context.outputs.length === 0) return null;
  return new EmitOwnershipIndex({
    emitDir: context.emitDir,
    bundledOutputs: context.bundledOutputs,
    emittedSources: executionProvenance(context),
    emittedSourceProofFailures: context.emittedSourceProofFailures,
    outputs: context.outputs,
    rootDir: context.runtimeRootDir,
  }).find(entry);
}

/**
 * Build what the program needs to run `entry`, and return its emitted entry.
 *
 * Every run checks the whole project first, as an uncached run does: a stored
 * project build holds only for a passing check, and otherwise the project
 * compiles, so a type error anywhere in it stops the run before the program
 * starts. The entry alone (`buildEntryProject`) follows when the project does
 * not select it. Either build is restored from the store while its stored build
 * still holds.
 */
function buildForEntry(
  context: ReturnType<typeof createProjectContext>,
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
  entry: string,
): string | null {
  buildProject(context, options);
  const emitted = emittedEntryOf(context, entry);
  if (emitted !== null) return emitted;
  // Only the entry-alone manifest survives. Release the unused project now
  // so the next registered root can adopt it after replaying its inputs.
  RuntimeEmitBundle.release(context.emitDir);
  if (options.parkRuntimeBuilds && context.runtimeBuildCacheDir !== undefined) {
    const release = () =>
      RuntimeBuildCache.parkRequested(
        context.processDir,
        context.runtimeBuildCacheDir,
        context.canChangeRuntimeRun,
        context.emitDir,
      );
    if (context.canChangeRuntimeRun === undefined) release();
    else if (context.canChangeRuntimeRun(context.processDir))
      withRuntimeDirectoryLock(
        context.cacheDir,
        release,
        context.systemProjectRoots,
      );
  }
  buildEntryProject(context, options, entry);
  return emittedEntryOf(context, entry);
}

/**
 * Compile an entry the whole-project build did not emit, through a project that
 * inherits every option and declares only the entry, then point the context at
 * that build.
 *
 * The build is kept in the runtime build store as the project build is, so a
 * later run of an entry outside `include` restores it instead of compiling it
 * again; its publication runs after the project build's.
 */
function buildEntryProject(
  context: ReturnType<typeof createProjectContext>,
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
  entry: string,
): void {
  const request = entryProjectRequest(context, options, entry);
  // A restore can acquire the entry's index before the build returns (#3309).
  context.emitDir = request.emitDir;
  useEntryBuild(context, buildSingleRootProject(request));
}

/** The entry-alone request of this run, stored when the run has a store. */
function entryProjectRequest(
  context: ReturnType<typeof createProjectContext>,
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
  entry: string,
) {
  const store = context.runtimeBuildCacheDir;
  return {
    checked: true,
    emitDir: path.join(context.virtualRoot, ENTRY_PROJECT_EMIT_DIR),
    key: context.runtimeCacheKey,
    options: {
      ...options,
      cacheDir: context.pluginCacheDir,
      resolvedCompiler: context.compiler,
    },
    projectRoot: context.root,
    role: "entry" as const,
    source: entry,
    tsconfig: context.tsconfig,
    runtime:
      store === undefined
        ? undefined
        : {
            directory: store,
            canChange: context.canChangeRuntimeRun,
            runDir: context.processDir,
            onCompile: options.onCompile,
            ...(options.parkRuntimeBuilds === true
              ? { parkIn: context.processDir }
              : {
                  defer: (publication: RuntimeBuildCache.Publication) => {
                    context.publications.push(publication);
                  },
                }),
          },
  };
}

/** Point the context at an entry-alone build. */
function useEntryBuild(
  context: ReturnType<typeof createProjectContext>,
  built: ReturnType<typeof buildSingleRootProject>,
): void {
  context.bundledOutputs = built.bundledOutputs;
  context.emittedSourceProofFailures = built.emittedSourceProofFailures;
  context.outputs = EmitOwnershipIndex.listOutputs(
    context.emitDir,
    built.bundledOutputs === true,
  );
  context.emittedSources = requireEmitProvenance(
    built.emittedSources,
    context.tsconfig,
  );
  // The context keeps the project's own module options: the synthesized config
  // only extends it with overrides that do not touch the module format.
  context.runtimeRootDir = built.rootDir;
}

/**
 * The entry in the filesystem's own spelling, symlinked file included.
 *
 * Node is what forces the choice. Without `--preserve-symlinks` it keys a
 * module by its real path, so the runtime hooks identify a served file that way
 * too — and the emit has to be findable under the same name. tsgo does not
 * force anything: it takes `files` verbatim and never resolves them, which is
 * exactly why it must be handed the spelling Node will use rather than a
 * different one.
 *
 * An entry spelled any other way is not a nicer name for the same file. The
 * gate would claim to own an emit the runtime then refuses to serve, and the
 * entry would run through the orphan type-strip lane with the project's
 * transform plugins, `target`, `paths`, and source map all silently dropped —
 * from a run that still prints and still exits zero.
 *
 * Resolving the link can place the entry outside the project, which is the
 * truth rather than a cost: the file genuinely lives there. The project build
 * then does not emit it, and the entry-only build, whose private layout is
 * rooted at the volume, compiles it wherever it lives.
 */
function resolveEntrySpelling(cwd: string, entryFile: string): string {
  const identities = createFilesystemPathIdentityContext({
    throwOnRealpathError: false,
  });
  return identities.resolve(path.resolve(cwd, entryFile)).path;
}

/**
 * Directory-safe identity for one prepared runtime. Direct `ttsx` names its
 * directory by this process's run key (`runtimeRunKey`); the public preload
 * supplies a distinct key for every late TypeScript root so one preparation
 * cannot erase another's emit.
 */
function resolveRuntimeCacheKey(runtimeCacheKey: string | undefined): string {
  const key = runtimeCacheKey ?? runtimeRunKey();
  if (!/^[A-Za-z0-9._-]+$/.test(key) || key === "." || key === "..") {
    throw new Error(`ttsx: invalid runtime cache key ${JSON.stringify(key)}`);
  }
  return key;
}

/**
 * Discover the project and acquire a pinned, process-owned runtime generation.
 * One effective-options reader serves source-root selection, emit profile and
 * argument lowering for the initial project request. A single-entry fallback
 * prepares its own changed request; no reader is reused across invocations.
 *
 * The cache-root identity is fixed before descriptor execution can retarget a
 * lexical alias. Under its directory lock, abandoned generations are swept and
 * this run claims one private layout. The returned context owns it until
 * failure cleanup or successful transfer to the execution caller.
 *
 * @param discoveryFile - The entry as the user named it. Project discovery
 *   walks up from here, so it must not be retargeted through a symlink.
 */
function createProjectContext(
  cwd: string,
  discoveryFile: string,
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
) {
  const project = options.project
    ? readProjectConfig({
        cwd,
        projectRoot: options.projectRoot,
        tsconfig: path.resolve(cwd, options.project),
      })
    : discoverOwningProject(cwd, discoveryFile, options);
  const tsconfig = project.path;
  const root = project.root;
  // Relative response requests use the selected project's compiler cwd, which
  // can differ from the invocation directory or a solution's nearest config.
  // Refuse watch before effective-option reporting, cache writes or compilation.
  assertTtsxNoWatch(options.passthrough ?? [], root);
  const explicitCacheDir = resolveCacheDir(cwd, options.cacheDir);
  const env = SidecarEnvironment.merge(process.env, options.env);
  const defaultCache =
    explicitCacheDir === undefined
      ? defaultRuntimeCacheDir(root, env)
      : undefined;
  const cacheDirSpelling = explicitCacheDir ?? defaultCache?.runtime;
  const runtimeCacheKey = resolveRuntimeCacheKey(options.runtimeCacheKey);
  // These adapters consume one original compiler request before generation
  // acquisition. Native expansion remains owned by the upstream compiler.
  const effectiveOptions = readEffectiveCompilerOptions(
    project,
    options.passthrough,
    options.binary,
    env,
    undefined,
    () => openRunRecords(cwd, root, options, env),
  );
  const privateEmitRootDir = resolveRuntimeSourceRoot(
    project,
    effectiveOptions,
  );
  // Resolved once: resolution costs a realpath (and, for a missing directory on
  // Windows, a case-sensitivity probe).
  const runtimeRootDir = createFilesystemPathIdentityContext({
    throwOnRealpathError: false,
  }).resolve(privateEmitRootDir).path;
  const emitProfile = runtimeEmitProfile(
    project,
    options.passthrough,
    options.binary,
    effectiveOptions,
  );
  const runtimePassthrough = runtimeCompilerArgs(
    project,
    options.passthrough,
    options.binary,
    effectiveOptions,
  );
  const systemCache =
    cacheDirSpelling === undefined
      ? claimSystemRuntimeCacheDirectory(
          root,
          projectConsumerRoots(project.identity),
          runtimeCacheKey,
        )
      : undefined;
  const cacheDir =
    systemCache?.cacheDir ?? pinRuntimeCacheDirectory(cacheDirSpelling!);
  // The lowered orphan sources outlive the run, so they live in the resolved
  // cache root beside every other persistent part of it. ttsc collects the roots
  // it chose itself, in the workspace or in system temp.
  const cacheRoot =
    defaultCache === undefined || defaultCache.runtime === defaultCache.root
      ? cacheDir
      : path.dirname(cacheDir);
  if (defaultCache?.collected === true || systemCache !== undefined)
    SourceBuildCacheLayout.pruneCacheFiles(cacheRoot);
  if (systemCache !== undefined)
    collectSystemRuntimeCaches(cacheDir, systemCache.projectRoots);
  // Validate the project index, sweep abandoned runs, and publish this run's
  // owner in one locked transaction.
  // Clean can never observe a newly selected but still unowned index.
  const processDir =
    systemCache?.processDir ??
    claimRuntimeProjectDirectory(cacheDir, runtimeCacheKey);
  const virtualRoot = path.join(processDir, "fs");
  const emitDir = virtualPath(
    virtualRoot,
    project.compilerOptions.outDir || runtimeRootDir,
  );
  return {
    project,
    // Lowered argv is build input, not authority for another effective-options
    // or completed-emit provenance observation. The reader remains call-local.
    runtimePassthrough,
    tsconfig,
    root,
    cacheDir,
    runtimeCacheKey,
    processDir,
    canChangeRuntimeRun: systemCache?.canChange,
    systemProjectRoots: systemCache?.projectRoots,
    pluginCacheDir:
      explicitCacheDir !== undefined || cacheDirSpelling === undefined
        ? cacheDir
        : undefined,
    runtimeBuildCacheDir:
      options.runtimeCache === false ||
      env.TTSX_DISABLE_CACHE === "1" ||
      env.TTSC_PLUGIN_DESCRIPTOR_LOAD === "1"
        ? undefined
        : path.join(
            cacheRoot,
            SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
          ),
    orphanCacheDir: path.join(
      cacheRoot,
      SourceBuildCacheLayout.ORPHAN_CACHE_DIRNAME,
    ),
    virtualRoot,
    emitDir,
    // The source-tree root the emit mirrors (tsgo strips this prefix). Used to
    // map a source `.ts` back to its emitted `.js` when the runtime hooks serve
    // the built entry under its source URL.
    runtimeRootDir,
    // Compiler input names retain their lexical project spelling. Physical
    // runtime lookup coordinates must not become a containment override.
    privateEmitRootDir,
    // The option that decides the emit format, so the runtime hooks classify
    // each served file the same way tsgo chose when emitting it. A `--module`
    // forwarded before the entry decides the emit as much as the config does,
    // so both are read.
    moduleOptions: emitProfile.moduleOptions,
    // Force a source map on the transient runtime emit only when the build
    // would carry none — when the project or a forwarded flag already emits
    // `sourceMap` or `inlineSourceMap`, the serve path inlines/absolutizes that
    // map, so no override is needed.
    forceRuntimeSourceMap: emitProfile.forceRuntimeSourceMap,
    built: false,
    compiler: undefined as ReturnType<typeof resolveTsgo> | undefined,
    publications: [] as RuntimeBuildCache.Publication[],
    bundledOutputs: undefined as true | undefined,
    outputs: [] as readonly string[],
    emittedSourceProofFailures: undefined as
      | Readonly<Record<string, string>>
      | undefined,
    emittedSources: undefined as
      | Readonly<Record<string, readonly string[]>>
      | undefined,
  };
}

/**
 * The project that owns `file`, found the way the language service finds it.
 *
 * The nearest config is where discovery starts, not where it has to stop. A
 * solution-style config (`"files": []` plus `references`) owns nothing itself,
 * and compiling an entry through it applies its empty options to code whose
 * real project sets `experimentalDecorators`, `jsx`, or `paths`. When the
 * nearest config does not contain the file, the referenced project that does is
 * used; an explicit `-P` skips all of this.
 */
function discoverOwningProject(
  cwd: string,
  file: string,
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
): ReturnType<typeof readProjectConfig> {
  const nearest = readProjectConfig({
    cwd,
    file,
    projectRoot: options.projectRoot,
  });
  const env = SidecarEnvironment.merge(process.env, options.env);
  const owning = resolveOwningProjectConfig({
    binary: options.binary,
    env,
    file,
    parsed: nearest.configFiles,
    // An unchanged solution is selected without a compiler
    // (samchon/ttsc#2455).
    records: () => openRunRecords(cwd, nearest.root, options, env),
    tsconfig: nearest.path,
  });
  return owning === path.resolve(nearest.path)
    ? nearest
    : readProjectConfig({
        cwd,
        projectRoot: options.projectRoot,
        tsconfig: owning,
      });
}

/**
 * Open the store of the compiler's answers under the root the run's own records
 * go to, or nothing for a run without a persistent cache.
 */
function openRunRecords(
  cwd: string,
  projectRoot: string,
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
  env: NodeJS.ProcessEnv,
): PluginContentIdentities.Store | undefined {
  return options.runtimeCache === false ||
    env.TTSX_DISABLE_CACHE === "1" ||
    env.TTSC_PLUGIN_DESCRIPTOR_LOAD === "1"
    ? undefined
    : PluginContentIdentities.open({
        projectRoot,
        cacheDir: resolveCacheDir(cwd, options.cacheDir),
        env,
      });
}

/**
 * Select the compiler's lexical private layout root. The context independently
 * resolves its physical spelling for comparisons with served source files.
 *
 * Private ordinary emit without a declared root uses the native volume root.
 * Unlike the compiler's config-directory default, this does not impose a new
 * containment error when a check-only project imports sources outside that
 * directory. Explicit and composite roots retain their containment policy.
 * TsgoArguments and dependency serving use the same private layout selection.
 *
 * Resolving the selected root in the context is the other half of
 * `resolveEntrySpelling`, and skipping it leaves the comparison mixed rather
 * than merely imprecise. `project.root` arrives through plain
 * `fs.realpathSync`, which resolves reparse points but leaves a Windows 8.3
 * component alone, while the entry arrives through `fs.realpathSync.native`,
 * which expands it — and `path.relative` folds case but not 8.3. A declared
 * `rootDir` is worse still: it is joined verbatim, so a `rootDir` that is
 * itself a symlinked directory never resolves at all. Either way the gate reads
 * an in-project entry as outside its own root, pays a second whole build for
 * it, and publishes a wider root than the project has.
 *
 * The pass costs nothing in agreement with the root tsgo was pinned to, which
 * stays unresolved on purpose so it matches the spelling tsgo gives the input
 * file names it compares against it. Only the prefix differs between the two;
 * each side strips its own, so the relative path below the root — the part that
 * decides where the emit lands and where the lookup reads — is identical.
 */
function resolveRuntimeSourceRoot(
  project: ReturnType<typeof readProjectConfig>,
  effective: ReturnType<typeof readEffectiveCompilerOptions>,
): string {
  // A `--rootDir` forwarded before the entry reaches the compiler after the
  // config, so it is the root the outputs are laid out against. Invalid
  // arguments fail the build on their own; an unreadable effective config keeps
  // the declared root until then. A readable explicit reset uses the project
  // private default instead of reviving the declared root.
  const rootDir =
    effective === null ? project.compilerOptions.rootDir : effective("rootDir");
  return privateRuntimeRootDir(
    project.root,
    rootDir,
    effective === null
      ? project.compilerOptions.composite
      : effective("composite"),
  );
}

/**
 * Complete the context's checked project build once, with all compiler output
 * locations confined to its private emit directory.
 *
 * The private directory holds compiler output only. The runtime hooks serve it
 * under each source's own path, so nothing of the user's tree is linked or
 * copied beside it: linking a file moves its change time and link count, which
 * every metadata proof of that file reads (samchon/ttsc#1852). Only a
 * successful build publishes the completed context. Failure releases the
 * claimed generation and preserves the compiler's diagnostic output in the
 * thrown error.
 */
function buildProject(
  context: ReturnType<typeof createProjectContext>,
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
): void {
  if (context.built) return;

  // A successful empty solution may write no directory. Own an empty output
  // container before compilation so its inventory can still prove exclusion
  // and select the checked single-entry lane without hiding enumeration errors.
  if (context.canChangeRuntimeRun?.(context.emitDir) === false)
    throw new Error(`ttsx: unsafe system runtime output: ${context.emitDir}`);
  fs.mkdirSync(context.emitDir, { recursive: true });
  const result = runBuild({
    binary: options.binary,
    checkers: options.checkers,
    cwd: context.root,
    emit: true,
    env: options.env,
    cacheDir: context.pluginCacheDir,
    runtimeCacheDir: context.runtimeBuildCacheDir,
    canChangeRuntimeBuild: context.canChangeRuntimeRun,
    runtimeBuildRunDir: context.processDir,
    onRuntimeCompile: options.onCompile,
    bundleRuntimeOutputs: true,
    outDir: context.emitDir,
    // Every output this build writes stays in ttsx's private directory: a
    // declared `declarationDir`, `tsBuildInfoFile`, or `outFile`, and any
    // output location forwarded on the command line, would otherwise land in
    // the user's tree.
    isolateOutputsTo: context.emitDir,
    passthrough: context.runtimePassthrough,
    // `context.emitDir` is ttsx's own temp directory, not an output the project
    // asked for. A private ordinary volume-root layout permits the full input
    // graph without adding config-directory containment to a check-only
    // project. Declared and composite roots retain their compiler policy,
    // matching the root recorded by resolveRuntimeSourceRoot above.
    pinInferredRootDir: true,
    privateEmitRootDir: context.privateEmitRootDir,
    // Emit a source map on the transient entry emit (a PID-isolated temp dir,
    // never the consumer's `outDir`) so the serve path can inline it under the
    // source URL. Routed as a dedicated build option, not a forwarded tsgo
    // flag, so it never reaches a native plugin host's argument parser.
    forceRuntimeSourceMap: context.forceRuntimeSourceMap,
    forceEmitProvenance: true,
    pluginConfigDir: options.pluginConfigDir,
    plugins: options.plugins,
    quiet: true,
    resolvedCompiler: context.compiler,
    resolvedProject: context.project,
    singleThreaded: options.singleThreaded,
    tsconfig: context.tsconfig,
    // Stored while the program runs, not before it starts (samchon/ttsc#1859),
    // or parked when the run ends by a host that cannot advance it meanwhile.
    ...(options.parkRuntimeBuilds === true
      ? { runtimePublicationRunDir: context.processDir }
      : {
          deferRuntimePublication: (
            publication: RuntimeBuildCache.Publication,
          ) => {
            context.publications.push(publication);
          },
        }),
  });
  if (result.status === 0) {
    context.bundledOutputs = result.bundledOutputs;
    context.outputs = EmitOwnershipIndex.listOutputs(
      context.emitDir,
      result.bundledOutputs === true,
    );
    // An empty solution may not run an emitting producer. Its observed empty
    // inventory selects the entry-only build, which must prove its own writes.
    context.emittedSources =
      context.outputs.length === 0
        ? undefined
        : requireEmitProvenance(result.emittedSources, context.tsconfig);
    context.emittedSourceProofFailures = result.emittedSourceProofFailures;
    context.built = true;
    return;
  }

  const detail = [
    `ttsx: project check failed for ${context.tsconfig}`,
    result.stderr || result.stdout,
  ]
    .filter((line) => line.trim().length !== 0)
    .join("\n");
  throw new Error(detail);
}

/**
 * Validate a completed producer's ledger before publishing its runtime context.
 * An empty record is authoritative absence; an omitted or malformed record must
 * not be replaced by source-map or filename inference.
 */
function requireEmitProvenance(
  value: unknown,
  tsconfig: string,
): Readonly<Record<string, readonly string[]>> {
  if (!RuntimeEmitProvenance.isRecord(value)) {
    throw new Error(
      `ttsx: selected emitting producer cannot provide source ownership for ${JSON.stringify(tsconfig)}`,
    );
  }
  return value;
}

/**
 * Read the ledger already validated when this context's build completed.
 * Preparation cannot route or transfer a context whose build never published
 * it.
 */
function executionProvenance(
  context: ReturnType<typeof createProjectContext>,
): Readonly<Record<string, readonly string[]>> {
  if (context.emittedSources === undefined) {
    throw new Error("ttsx: completed emit has no source ownership record");
  }
  return context.emittedSources;
}

/**
 * The runtime cache a run uses when `--cache-dir` names none: the `ttsx` area
 * below the source-plugin cache root selected for the same project and
 * environment. A refused automatic workspace location leaves system temp
 * selection and acquisition to the caller.
 *
 * Every run writes its output into a directory of its own below the cache and
 * removes it on exit, so any writable parent serves; the workspace-local
 * default keeps related projects together. A `--cache-dir` the user named is
 * never replaced: it is the user's choice, and a failure there is reported.
 */
function defaultRuntimeCacheDir(
  root: string,
  env: NodeJS.ProcessEnv,
):
  | {
      /** Whether ttsc collects the root, which it does for its own default. */
      collected: boolean;

      /** The cache root the runtime directory lives in. */
      root: string;

      /** The runtime's own directory. */
      runtime: string;
    }
  | undefined {
  try {
    const paths = resolveSourceBuildCachePaths(root, undefined, env);
    const local = path.join(
      paths.root,
      SourceBuildCacheLayout.RUNTIME_CACHE_DIRNAME,
    );
    if (!env.TTSC_CACHE_DIR) {
      SourceBuildCacheLayout.markDefaultWorkspaceCacheRoot(paths.root);
    }
    const runtime = !env.TTSC_CACHE_DIR
      ? SourceBuildCacheLayout.canonicalPluginCacheRoot(local)
      : local;
    return {
      collected: !env.TTSC_CACHE_DIR,
      root: paths.root,
      runtime,
    };
  } catch (error) {
    if (
      env.TTSC_CACHE_DIR ||
      !SourceBuildCacheLayout.refusesDefaultPath(error)
    ) {
      throw error;
    }
  }
  return undefined;
}

/**
 * Claim system storage outside the selected projects. A permission refusal
 * during pinning or lock-directory creation can advance to another candidate. A
 * started run transaction or a lock cleanup error retains its own failure.
 */
function claimSystemRuntimeCacheDirectory(
  root: string,
  additionalProjectRoots: readonly string[],
  runKey: string,
): {
  cacheDir: string;
  processDir: string;
  canChange: (directory: string) => boolean;
  projectRoots: readonly string[];
} {
  let refusal: unknown;
  const projectRoots = [
    root,
    ...additionalProjectRoots,
    ...systemTempOutsideProject.invocationRoot(process.cwd()),
    ...OwnedSynchronousProcess.additionalProjectRoots(),
  ];
  for (const { directory } of systemTempOutsideProject.candidates(
    root,
    projectRoots,
  )) {
    let pinned = false;
    let claimStarted = false;
    try {
      const cacheDir = pinSystemRuntimeCachePath(root, directory, projectRoots);
      if (cacheDir === undefined) continue;
      pinned = true;
      const canChange = (run: string) =>
        systemRuntimeRunCanChange(run, cacheDir, projectRoots);
      const processDir = claimRuntimeProjectDirectory(
        cacheDir,
        runKey,
        (runtimeRoot, claim) =>
          withRuntimeDirectoryLock(
            runtimeRoot,
            (sustain) => {
              claimStarted = true;
              return claim(sustain);
            },
            projectRoots,
          ),
        canChange,
      );
      return { cacheDir, processDir, canChange, projectRoots };
    } catch (error) {
      if (
        claimStarted ||
        (pinned &&
          (error as NodeJS.ErrnoException | null)?.syscall !== "mkdir") ||
        !SourceBuildCacheLayout.refusesDefaultPath(error)
      )
        throw error;
      refusal ??= error;
    }
  }
  throw (
    refusal ??
    new Error(`ttsx: no existing system temporary directory outside ${root}`)
  );
}

/** Pin a string-addressable cache before descriptors can retarget its alias. */
function pinRuntimeCacheDirectory(directory: string): string {
  if (process.platform === "win32") {
    fs.mkdirSync(directory, { recursive: true });
    return createFilesystemPathIdentityContext().resolve(directory).path;
  }

  const observe = (location: string): string => {
    const physical = RuntimeFilesystem.realpathWitness(location);
    if (physical.includes("\0"))
      throw new Error(
        `ttsx: runtime cache directory has no UTF-8 path: ${directory}`,
      );
    return physical;
  };
  const missing: string[] = [];
  let parent = directory;
  for (;;) {
    let physical: string;
    try {
      physical = observe(parent);
    } catch (error) {
      const ancestor = path.dirname(parent);
      if (
        (error as NodeJS.ErrnoException).code !== "ENOENT" ||
        ancestor === parent
      )
        throw error;
      missing.push(path.basename(parent));
      parent = ancestor;
      continue;
    }
    // Native mkdir must still interpret any parent components in the suffix.
    const target =
      missing.length === 0
        ? physical
        : `${physical === "/" ? "" : physical}/${missing.reverse().join("/")}`;
    fs.mkdirSync(target, { recursive: true });
    return observe(target);
  }
}

/**
 * Relinquish a pinned generation under its runtime-directory lock, and remove
 * it when no other process owns it. Cleanup is best effort during failure
 * handling; a cleanup error must not hide the original compiler or preparation
 * error.
 *
 * A dependency prebuild worker the caller started beside the build owns the run
 * too, so a failed preparation leaves the directory to whoever finds it
 * abandoned: the caller once it stopped its workers, or the next run's sweep.
 * Whoever removes it first parks the builds its processes asked to keep.
 */
function removeRuntimeOutput(
  directory: string,
  runtimeCacheDir: string,
  canChange?: (directory: string) => boolean,
  systemProjectRoots?: readonly string[],
): void {
  try {
    if (canChange?.(directory) === false) return;
    const remove = (sustain: () => void) => {
      if (canChange?.(directory) === false) return;
      ProcessOwnedDirectory.relinquish(directory);
      const ownership = ProcessOwnedDirectory.ownership(directory);
      if (ownership !== "abandoned" && ownership !== "unowned") return;
      if (canChange?.(directory) === false) return;
      const tree = systemRuntimeRunTree(directory, canChange);
      if (tree === "protected") return;
      RuntimeBuildCache.parkRequested(
        directory,
        path.join(
          runtimeCacheDir,
          SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
        ),
        canChange,
      );
      if (
        tree === "emitted-marker" ||
        !RuntimeTrash.retire(directory, runtimeCacheDir, canChange)
      ) {
        sustain();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    };
    withRuntimeDirectoryLock(runtimeCacheDir, remove, systemProjectRoots);
  } catch {
    // Best effort: cleanup must not hide the original preparation failure.
  }
}

/**
 * Map an absolute path into a stable, filesystem-safe subtree under `root`.
 *
 * On POSIX the root is always `/`, so every path shares the same prefix —
 * represented here as `"posix"`. On Windows, drive letters and UNC roots each
 * get a full SHA-256 label of their UTF-16 root spelling. This fixed-size
 * native component distinguishes roots such as UNC shares `a-b` and `a_b` under
 * the hash's collision-resistance premise, without punctuation folding or
 * expansion beyond the host's component-length limit. Relative paths remain
 * unchanged.
 */
function virtualPath(root: string, absolute: string): string {
  const parsed = path.parse(path.resolve(absolute));
  const label =
    parsed.root === path.sep
      ? "posix"
      : crypto
          .createHash("sha256")
          .update(parsed.root, "utf16le")
          .digest("hex");
  const relative = path.relative(parsed.root, path.resolve(absolute));
  return path.join(root, label, relative);
}
