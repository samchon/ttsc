import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { EmitOwnershipIndex } from "../../compiler/internal/EmitOwnershipIndex";
import { RuntimeBuildCache } from "../../compiler/internal/build/RuntimeBuildCache";
import { privateRuntimeRootDir } from "../../compiler/internal/build/privateRuntimeRootDir";
import { runBuild } from "../../compiler/internal/build/runBuild";
import { defaultExcludeOverlay } from "../../compiler/internal/project/defaultExcludeOverlay";
import { projectConsumerRoots } from "../../compiler/internal/project/projectConsumerRoots";
import { readProjectConfig } from "../../compiler/internal/project/readProjectConfig";
import { resolveOwningProjectConfig } from "../../compiler/internal/project/resolveOwningProjectConfig";
import { readEffectiveCompilerOptions } from "../../compiler/internal/readEffectiveCompilerOptions";
import { SidecarEnvironment } from "../../compiler/internal/sharedHost/SidecarEnvironment";
import { OwnedSynchronousProcess } from "../../internal/OwnedSynchronousProcess";
import { RuntimeTrash } from "../../internal/RuntimeTrash";
import { createFilesystemPathIdentityContext } from "../../internal/pathIdentity/createFilesystemPathIdentityContext";
import { systemTempOutsideProject } from "../../internal/systemTempOutsideProject";
import { SourceBuildCacheLayout } from "../../plugin/internal/source/SourceBuildCacheLayout";
import { recordCacheFileUse } from "../../plugin/internal/source/recordCacheFileUse";
import { resolveSourceBuildCachePaths } from "../../plugin/internal/source/resolveSourceBuildCachePaths";
import type { TtscCommonOptions } from "../../structures/internal/TtscCommonOptions";
import { KeptPrivateConfig } from "./KeptPrivateConfig";
import { assertTtsxNoWatch } from "./assertTtsxNoWatch";
import { buildSingleRootProject } from "./buildSingleRootProject";
import { resolveCacheDir } from "./resolveCacheDir";
import { type OwningModuleOptions } from "./runtime/OwningModuleOptions";
import { ProcessOwnedDirectory } from "./runtime/ProcessOwnedDirectory";
import { RuntimeEmitProvenance } from "./runtime/RuntimeEmitProvenance";
import { RuntimeFilesystem } from "./runtime/RuntimeFilesystem";
import { claimRuntimeProjectDirectory } from "./runtime/claimRuntimeProjectDirectory";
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
 * failure attempts relinquishment and removal here; native lock or cleanup
 * failure can prevent release. Context construction owns its acquisition
 * failures. Successful execution must release the transferred directory through
 * the runtime directory protocol.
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
 * @evidence contracts/performance.md#reuse-equivalent-work A context retains the accepted producer record and output inventory for lookup and transfer, without synthesizing ownership or re-reading producer observations. Lookup indexes are constructed per lookup. One original-request reader serves source-root selection, the profile and argument lowering within this context; changed lowered arguments and completed-emit provenance keep their separate observations. Checked fallback shares its own overlay reader within that build and then replaces the generation and recomputes the context profile.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A returned context owns one claimed generation at the resolved cache coordinate. Later failures attempt relinquishment and recursive removal under its cooperative lock; cleanup errors are swallowed to preserve the initiating failure and can retain storage. Success transfers cleanupDir and runtimeCacheDir to the caller, while delegated compilers, identity contexts and construction failures retain their own lifecycle responsibilities.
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
     * Called once the run directory exists, before the entry project builds, so
     * the caller can start work that runs beside that build.
     */
    onRuntimeDirectory?: (run: {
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
    options.onRuntimeDirectory?.({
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
      cleanupDir: context.processDir,
      emitDir: context.emitDir,
      entryFile: emittedEntry,
      runtimeCacheDir: context.cacheDir,
      canChangeRuntimeRun: context.canChangeRuntimeRun,
      systemProjectRoots: context.systemProjectRoots,
      runtimeRunsDir: path.dirname(context.processDir),
      entrySource: entry,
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
    removeRuntimeOutput(
      context.processDir,
      context.cacheDir,
      context.canChangeRuntimeRun,
      context.systemProjectRoots,
    );
    throw error;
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
  useEntryBuild(
    context,
    options,
    request.emitDir,
    buildSingleRootProject(request),
  );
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
    options: { ...options, cacheDir: context.pluginCacheDir },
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
  options: NonNullable<Parameters<typeof prepareExecution>[1]>,
  emitDir: string,
  built: ReturnType<typeof buildSingleRootProject>,
): void {
  context.emitDir = emitDir;
  context.bundledOutputs = built.bundledOutputs;
  context.emittedSourceProofFailures = built.emittedSourceProofFailures;
  context.outputs = EmitOwnershipIndex.listOutputs(
    emitDir,
    built.bundledOutputs === true,
  );
  context.emittedSources = requireEmitProvenance(
    built.emittedSources,
    context.tsconfig,
  );
  context.runtimeRootDir = built.rootDir;
  // Classified by the project itself: the synthesized config only extends it
  // with overrides that do not touch the module format, and a per-run one is
  // already removed, so a response file expanded through `--showConfig` could
  // not read it again.
  context.moduleOptions = runtimeEmitProfile(
    context.project,
    options.passthrough,
    options.binary,
  ).moduleOptions;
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
  // The directories the project's own build writes into, which its config
  // leaves out of the file set unless it declares an `exclude`. A forwarded
  // path is relative to the build's working directory, the project root.
  const outputDirectories = (["outDir", "declarationDir"] as const).flatMap(
    (name) => {
      const value =
        effectiveOptions === null
          ? project.compilerOptions[name]
          : effectiveOptions(name);
      return typeof value === "string" && value.length !== 0
        ? [path.resolve(root, value)]
        : [];
    },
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
  // cache root beside every other persistent part of it, and a default root
  // collects them with the rest.
  const cacheRoot =
    defaultCache === undefined || defaultCache.runtime === defaultCache.root
      ? cacheDir
      : path.dirname(cacheDir);
  if (defaultCache?.collected === true)
    SourceBuildCacheLayout.pruneCacheFiles(cacheRoot);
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
    outputDirectories,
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
    // The tsconfig options that decide the emit format, so the runtime hooks
    // classify each served file the same way tsgo chose when emitting it.
    // `target` belongs here as much as `module` does: with `module` absent tsgo
    // derives the module kind from `target`, so publishing only `module` makes
    // the hooks guess. A `--module` forwarded before the entry decides the
    // emit as much as the config does, so both are read.
    moduleOptions: emitProfile.moduleOptions,
    // Force a source map on the transient runtime emit only when the build
    // would carry none — when the project or a forwarded flag already emits
    // `sourceMap` or `inlineSourceMap`, the serve path inlines/absolutizes that
    // map, so no override is needed.
    forceRuntimeSourceMap: emitProfile.forceRuntimeSourceMap,
    built: false,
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
  const owning = resolveOwningProjectConfig({
    binary: options.binary,
    env: SidecarEnvironment.merge(process.env, options.env),
    file,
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
  // The build overrides `outDir`, so the compiler would leave out the private
  // directory instead of the project's own outputs; a kept overlay states the
  // project's default exclude. Its use is recorded as a kept single-root
  // config's is: once no capture of the build can read its stamps.
  const kept = keepDefaultExcludeConfig(context);
  let pending = false;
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
    // Native plugins discover their config files from the original config's
    // directory, not the overlay's.
    pluginConfigDir:
      options.pluginConfigDir ??
      (kept === undefined ? undefined : path.dirname(context.tsconfig)),
    plugins: options.plugins,
    quiet: true,
    resolvedProject: kept?.project ?? context.project,
    singleThreaded: options.singleThreaded,
    tsconfig: kept?.file ?? context.tsconfig,
    // Stored while the program runs, not before it starts (samchon/ttsc#1859),
    // or parked when the run ends by a host that cannot advance it meanwhile.
    ...(options.parkRuntimeBuilds === true
      ? {
          runtimePublicationRunDir: context.processDir,
          onRuntimePublicationParkRequest: () => {
            pending = true;
          },
        }
      : {
          deferRuntimePublication: (
            publication: RuntimeBuildCache.Publication,
          ) => {
            pending = true;
            context.publications.push(
              kept === undefined
                ? publication
                : {
                    step: () => {
                      const progress = publication.step();
                      if (progress === true) recordCacheFileUse(kept.file);
                      return progress;
                    },
                    park: () => publication.park(),
                    request: () => publication.request(),
                  },
            );
          },
        }),
  });
  if (kept !== undefined && !pending && result.status === 0)
    recordCacheFileUse(kept.file);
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

  removeRuntimeOutput(
    context.processDir,
    context.cacheDir,
    context.canChangeRuntimeRun,
    context.systemProjectRoots,
  );
  const detail = [
    `ttsx: project check failed for ${context.tsconfig}`,
    result.stderr || result.stdout,
  ]
    .filter((line) => line.trim().length !== 0)
    .join("\n");
  throw new Error(detail);
}

/**
 * The kept config that restates the project's default exclude for a build that
 * moves its outputs (`defaultExcludeOverlay`), with the project read through
 * it, or undefined when the original config selects the same files or no place
 * below it keeps the type search, in which case the original builds.
 */
function keepDefaultExcludeConfig(
  context: ReturnType<typeof createProjectContext>,
): { file: string; project: ReturnType<typeof readProjectConfig> } | undefined {
  const overlay = defaultExcludeOverlay({
    configPaths: context.project.configPaths,
    tsconfig: context.tsconfig,
    templateOptions: () => {
      const restated: Record<string, unknown> = {};
      readProjectConfig(
        {
          cwd: context.root,
          projectRoot: context.root,
          tsconfig: context.tsconfig,
        },
        restated,
      );
      return restated;
    },
    outputs: context.outputDirectories,
  });
  if (overlay === undefined) return undefined;
  // Named by its text, which names the original config, so runs that forward
  // different output directories never rewrite each other's overlay.
  const text = JSON.stringify(overlay, null, 2);
  const file = KeptPrivateConfig.keep(
    path.dirname(context.tsconfig),
    `.ttsx-project.${crypto
      .createHash("sha256")
      .update(text)
      .digest("hex")
      .slice(0, 32)}.tsconfig.json`,
    text,
  );
  if (file === undefined) return undefined;
  return {
    file,
    project: readProjectConfig({
      cwd: context.root,
      projectRoot: context.root,
      tsconfig: file,
    }),
  };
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
            () => {
              claimStarted = true;
              return claim();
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
    const remove = () => {
      if (canChange?.(directory) === false) return;
      ProcessOwnedDirectory.relinquish(directory);
      const ownership = ProcessOwnedDirectory.ownership(directory, false);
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
      )
        fs.rmSync(directory, { recursive: true, force: true });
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
