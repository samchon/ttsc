import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { E2ETrace } from "../../../internal/E2ETrace";
import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { OwnedTempDirectory } from "../../../internal/OwnedTempDirectory";
import { SourceNativeRetirement } from "../../../internal/SourceNativeRetirement";
import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { CachePrunePolicy } from "./CachePrunePolicy";
import { GoSourceInputs } from "./GoSourceInputs";
import { GoToolResolution } from "./GoToolResolution";
import { GoWorkspaceEnvironment } from "./GoWorkspaceEnvironment";
import type { IPluginModuleReplaceDirectory } from "./IPluginModuleReplaceDirectory";
import type { ITtscBuildContributor } from "./ITtscBuildContributor";
import { NativeSourcePackages } from "./NativeSourcePackages";
import { PluginBinaryUse } from "./PluginBinaryUse";
import { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";
import { SourceBuildCachePreparation } from "./SourceBuildCachePreparation";
import type { SourceBuildFilesystemOperations } from "./SourceBuildFilesystemOperations";
import { SourcePackageArtifacts } from "./SourcePackageArtifacts";
import { SourcePluginAdmission } from "./SourcePluginAdmission";
import { SourcePluginWorkspace } from "./SourcePluginWorkspace";
import { buildUnderPluginLock } from "./buildUnderPluginLock";
import { computeCacheKey } from "./computeCacheKey";
import { createExternalSourceSnapshotLayout } from "./createExternalSourceSnapshotLayout";
import { ensureExecutableGoToolchain } from "./ensureExecutableGoToolchain";
import { goCommandFailure } from "./goCommandFailure";
import { goReplacementCommands } from "./goReplacementCommands";
import { goToolchainVariables } from "./goToolchainVariables";
import { pluginModuleReplaceDirectories } from "./pluginModuleReplaceDirectories";
import { pruneGoBuildCacheRoot } from "./pruneGoBuildCacheRoot";
import { prunePackageArtifactRoot } from "./prunePackageArtifactRoot";
import { prunePluginCacheRoot } from "./prunePluginCacheRoot";
import { readPluginBuildEnvironment } from "./readPluginBuildEnvironment";
import { resolveGoCompiler } from "./resolveGoCompiler";
import { resolvePluginGoModule } from "./resolvePluginGoModule";
import { spawnGoTool } from "./spawnGoTool";
import { waitForPluginBinary } from "./waitForPluginBinary";
import { withGoBuildCacheLease } from "./withGoBuildCacheLease";

/**
 * Build one Go source plugin into a cached executable.
 *
 * `opts.env` is the effective environment for this build; the caller merges
 * inherited and constructor layers using native environment-name identity so a
 * programmatic `TtscCompiler` instance can pin its own Go toolchain
 * (`TTSC_GO_BINARY`), Go build cache (`TTSC_GO_CACHE_DIR`), and Go build
 * variables (`GOFLAGS`, `CGO_*`, …) without mutating the shared `process.env`.
 * CLI callers omit it and inherit `process.env`, so ambient behavior is
 * unchanged.
 *
 * The cache key includes source and toolchain readings. The toolchain witness
 * must hold before Go reads replacement metadata during keying. Before
 * publication the scratch inputs are compared with their recorded digests and
 * the external toolchain witness is checked. Caller-supplied digests must
 * describe the intended inputs. Metadata-based witnesses and sequential
 * observations do not pin files against concurrent changes. Detected
 * differences fail publication. A changed toolchain discards the owned attempt,
 * then takes a new reading and executes or admits under its new key, for at
 * most three epochs. Source readings and request variables stay fixed; native,
 * source and cleanup failures do not retry. Only the successful epoch publishes
 * caller digests. The Go-owned object cache retains Go's tool/action identity
 * semantics; these attempts discard ttsc's failed binary and scratch, not Go's
 * object entries. Optional loader-required package ownership enters the key.
 * Its cold producer admits the entry and linked sources through Go metadata in
 * the actual materialized workspace before compilation; legacy cache artifacts
 * have a different key. Existing binary hits trust the cache producer and key
 * rather than rehashing executable bytes. Default caches are managed locally,
 * while explicit roots retain caller-managed pruning policy; a managed cache is
 * size-pruned after a binary this process compiled, never after adopting one
 * another process published. Every returned cache key registers a reader token
 * retained by this process until exit; registration shares the
 * builder/collector lease, and other consumers register independent readers.
 * Failure to establish ownership propagates. Private opt-in tracing records the
 * mandatory key-creation and pre-build witness gates and adds one diagnostic
 * observation after Go returns. That diagnostic read adds metadata work, not
 * publication permission. A discarded epoch is separately recorded when the
 * bounded build owner starts again.
 *
 * Each command ends placement reuse before the next cache write, including
 * artifact preparation and cleanup (#3335). A build that uses workspace package
 * artifacts takes the workspace lease even when the caller supplies a separate
 * Go object cache (#3391).
 *
 * Where nothing but change times moved, the toolchain is not changed yet:
 * another installation that links the same file of a package store moves them
 * too. It is read again, and an equal reading keeps the epoch with its
 * workspace and its binary (`buildEnvironmentHolds`).
 *
 * Explicit worker scopes check cancellation between build phases, copied source
 * entries and native commands, including reader admission and final
 * publication. Observed cancellation releases held leases and scratch without
 * starting a new post-build maintenance pass. Native calls and delegated
 * hashing can delay observation; these checkpoints do not impose a hard
 * execution deadline. A watch owner can receive external observations on final
 * failure. These observations support recovery and do not enter the successful
 * digest maps. Builds retain only the requested readings, staging writes until
 * the successful epoch (#3248).
 *
 * @evidence contracts/common.md#principled-implementation Each of at most three toolchain epochs compares materialized source digests and checks its own pre-read witness before Go reads replacement metadata, before build or publication, and before cache adoption. A changed epoch publishes nothing and starts again only after its scratch and key lease finish; first source readings and request variables remain fixed. Caller digest maps receive only successful authority. Opted-in cancellation guards stage, copy-entry, native-command, reader and publication admission, while cleanup still finishes. Metadata observations are not an atomic snapshot, and existing executable bytes remain trusted cache-producer output.
 * @evidence contracts/common.md#clear-and-simple-design One owner sequences target resolution, key creation, cache selection and fenced build coordination; private helpers own scratch materialization, Go workspace semantics and publication cleanup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A changed witness is accepted only through an equal second reading of the content behind a moved change time. A fresh epoch takes a new toolchain reading and performs the actual build or qualified adoption; source, native and cleanup failures stay terminal. No selected SDK tool is warmed by a special command, and no foreign environment or memo is rebased. Shared Go objects retain their owner's toolID/actionID contract; same-version custom tool semantics beyond that contract are not newly guaranteed.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain effective environment, recorded-input comparisons and their trust/observation limits, reader registration and managed versus explicit roots; option-map comments state their reading provenance with blank member separation.
 * @evidence contracts/portability.md#os-neutral-implementation Node path/physical-cache/temp APIs preserve native identities; executable resolution and Windows command handling are isolated owners, and the binary filename explicitly follows its executable platform.
 * @evidence contracts/performance.md#efficient-algorithms At most three epochs redo native toolchain observation, key construction, materialization and guarded admission; the first can key on the load's witnessed same-directory reading instead of observing the toolchain again, and later ones always observe it. Each can run one Go build, preceded by one batched package metadata command when the loader requires ownership admission. The shared compiler reader can itself make three version observations, hence at most nine such cold observations for a persistently moving compiler and no build when its key witness fails. Full-file bytes, entries, path/sort text, contributors, external trees and witness populations drive work. Scoped cancellation is sampled between phases/entries/commands and does not bound native calls or delegated hashing. First source digest readings are reused across epochs, while each scratch is independently checked. Existing lock contention has its separate wait budget and native Go compiler work remains delegated.
 * @evidence contracts/performance.md#reuse-equivalent-work Existing binaries and concurrent builders share the version/platform/source/environment key with reader admission before return, assuming trustworthy cache producers and supplied digest maps. The key's content digests come from the record store when their separable metadata still matches, so a new process does not read unchanged sources, SDK or compiler bytes to find an existing binary (#1722). An adopted binary can lend its final observations to the loader for the immediate source report. Waits and new attempts start fresh batches and compilation lends none. Fixed trimpath compilation removes disposable snapshot paths from Go object identities. Shared load readings and sequential source/toolchain comparisons reject observed changes; metadata reuse and unobserved concurrent mutation remain the underlying witnesses' limits.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Scratch directories and build/cache leases have finally-based cleanup, including cancellation; cancelled work admits no new post-build prune pass. Scratch removal or lease cleanup can fail, and selected synchronous child settlement does not join arbitrary descendants. Repeated commands can repeat external tool effects; only ttsc-owned failed outputs are discarded, and Go-owned object entries retain their existing lifetime. Pending binary cleanup is best-effort. Reader tokens and their process map grow with distinct physical keys until process exit. Managed pruning attempts age/LRU reclamation while protecting live, unknown and selected entries, so it is not a hard disk bound; explicit roots remain caller-managed.
 */
export function buildSourcePlugin(opts: {
  source: string;
  pluginName: string;
  baseDir: string;
  cacheDir?: string;
  contributors?: readonly ITtscBuildContributor[];
  env?: NodeJS.ProcessEnv;

  /**
   * The cache directories of this same project, `cacheDir` and environment,
   * shared by every build of the load; a standalone build prepares its own.
   */
  cache?: SourceBuildCachePreparation;

  /** Loader-required ownership of the entry and named linked packages. */
  packageOwnership?: readonly {
    entry: string;
    kind: "executable" | "linked";
  }[];

  /**
   * Digests of the environment each build directory is keyed on, shared by
   * every build of the load and filled with this build's (`computeCacheKey`),
   * so the load reports its plugin sources' states from the same reading.
   */
  environmentDigests?: Map<string, string>;

  /**
   * Witnesses of the readings in `environmentDigests` (`computeCacheKey`), so
   * the first epoch keys on a reading package selection already took. A
   * discarded epoch reads the toolchain again instead.
   */
  environmentWitnesses?: Map<string, PluginBuildEnvironmentWitness.Record>;

  /** The replacement lookups consumed by this build's cache key. */
  onReplacements?: (
    moduleRoot: string,
    rows: readonly IPluginModuleReplaceDirectory[],
  ) => void;

  /**
   * The successful workspace's external proof and source-replay eligibility. An
   * adopted binary also lends its final observations for the loader's immediate
   * source report. Never keep them over a callback, yield or build.
   */
  onWorkspaceEnvironment?: (
    workspace: {
      matchesSource: boolean;
      qualified: boolean;
      witness: PluginBuildEnvironmentWitness.Record;
    },
    currentReadings?: Map<string, string>,
  ) => void;

  /** External native observations retained when the final build attempt fails. */
  onWorkspaceFailure?: (witness: PluginBuildEnvironmentWitness.Record) => void;

  filesystem?: Partial<SourceBuildFilesystemOperations>;

  /**
   * Record store the loader opened for this load, so its key reuses content
   * identities across processes (#1722); a standalone build opens its own.
   */
  identities?: PluginContentIdentities.Store;

  label?: string;
  overlayDirs?: readonly string[];
  quiet?: boolean;

  /**
   * Digests of the source directories the caller's load already read, shared by
   * every build of the load and filled with each directory this build keys on
   * (`computeCacheKey`), so the load can report exactly what its binaries were
   * built from.
   */
  sourceDigests?: Map<string, string>;

  /**
   * Packages the caller's load selected (`NativeSourcePackages`), which a build
   * of the same content admits without asking Go again.
   */
  selections?: ReadonlyMap<string, NativeSourcePackages.Package>;

  /** Pinned-tool manifest readers shared only by this loader request. */
  goModReaders?: Map<string, SourcePluginWorkspace.GoModReader>;

  /**
   * What names the ttsc code that composes this build, `ttscVersion` by
   * default. A patch of the installation moves it, so the key takes it
   * (#2707).
   */
  buildLabel?: string;

  /** Published version of this ttsc, which its package artifacts state. */
  ttscVersion: string;
  tsgoVersion: string;

  /** Waits for another builder of the same binary. */
  wait?: typeof waitForPluginBinary;
}): string {
  OwnedSynchronousProcess.checkpoint();
  const env = SidecarEnvironment.merge(opts.env ?? process.env);
  // Source authority belongs to the request, not to a discarded toolchain
  // epoch. Keep its first readings even when the toolchain is read again.
  const sourceDigests = new BuildReadings(opts.sourceDigests);
  let recoveryWitness: PluginBuildEnvironmentWitness.Record | undefined;
  for (let attempt = 0; ; attempt += 1) {
    OwnedSynchronousProcess.checkpoint();
    const environmentDigests = new BuildReadings(opts.environmentDigests);
    // Only the first epoch may key on a reading taken before it; a discarded
    // epoch means the toolchain moved, so later ones read it again.
    const environmentWitnesses =
      opts.environmentWitnesses === undefined
        ? undefined
        : new BuildReadings(opts.environmentWitnesses, attempt === 0);
    try {
      const result = buildSourcePluginAttempt(
        attempt === 0 ? opts : { ...opts, goModReaders: undefined },
        env,
        sourceDigests,
        environmentDigests,
        environmentWitnesses,
        opts.onWorkspaceFailure === undefined
          ? undefined
          : (witness) => {
              recoveryWitness = witness;
            },
      );
      OwnedSynchronousProcess.checkpoint();
      sourceDigests.publish();
      environmentDigests.publish();
      environmentWitnesses?.publish();
      opts.onWorkspaceEnvironment?.(
        result.workspaceEnvironment,
        result.currentReadings,
      );
      return result.binary;
    } catch (error) {
      if (
        !(error instanceof PluginBuildEnvironmentChangedError) ||
        !error.retryable ||
        attempt === 2
      ) {
        if (recoveryWitness !== undefined)
          opts.onWorkspaceFailure?.(new Map(recoveryWitness));
        throw error;
      }
      E2ETrace.capabilityResolution(
        "plugin-build-environment-epoch-discarded",
        {
          pluginName: opts.pluginName,
          attempt: attempt + 1,
        },
      );
    }
  }
}

/** Only writes belong to the attempt. Sibling builds own their own entries. */
class BuildReadings<T> {
  public readonly pending = new Map<string, T>();
  private retained?: Map<string, T>;

  public constructor(
    private readonly shared: Map<string, T> | undefined,
    private readonly reuse = true,
  ) {}

  public get(directory: string): T | undefined {
    const held = this.pending.get(directory) ?? this.retained?.get(directory);
    if (held !== undefined || !this.reuse) return held;
    const reading = this.shared?.get(directory);
    // An intervening callback must not change the proof of the keyed bytes.
    if (reading !== undefined)
      (this.retained ??= new Map()).set(directory, reading);
    return reading;
  }

  public set(directory: string, value: T): Map<string, T> {
    return this.pending.set(directory, value);
  }

  public publish(): void {
    if (this.shared !== undefined)
      for (const [directory, value] of this.pending)
        this.shared.set(directory, value);
  }
}

/** One fresh toolchain reading and its guarded cache admission or build. */
function buildSourcePluginAttempt(
  opts: Parameters<typeof buildSourcePlugin>[0],
  env: NodeJS.ProcessEnv,
  sourceDigests: BuildReadings<string>,
  environmentDigests: BuildReadings<string>,
  environmentWitnesses:
    | BuildReadings<PluginBuildEnvironmentWitness.Record>
    | undefined,
  retainRecoveryWitness?: (
    witness: PluginBuildEnvironmentWitness.Record,
  ) => void,
): {
  binary: string;
  currentReadings?: Map<string, string>;
  workspaceEnvironment: Parameters<
    NonNullable<typeof opts.onWorkspaceEnvironment>
  >[0];
} {
  OwnedSynchronousProcess.checkpoint();
  const { dir, entry, source } = resolveSourceBuildTarget(opts);
  const overlayDirs = [
    ...(opts.overlayDirs ??
      SourcePluginWorkspace.withCompilerSource(
        SourcePluginWorkspace.findTtscOverlayDirs(),
        env,
      )),
  ].sort();
  const contributors = opts.contributors ?? [];
  const compiler = resolveGoCompiler(env);
  const environmentWitness: PluginBuildEnvironmentWitness.Record = new Map();
  retainRecoveryWitness?.(environmentWitness);
  const goBinary = GoToolResolution.resolveGoToolForBuild(
    compiler.binary,
    env,
    dir,
    environmentWitness,
  );
  ensureExecutableGoToolchain(goBinary, compiler.bundled);
  if (path.isAbsolute(goBinary))
    PluginBuildEnvironmentWitness.add(environmentWitness, goBinary);
  OwnedSynchronousProcess.checkpoint();
  const openIdentities = () =>
    PluginContentIdentities.open({
      projectRoot: opts.baseDir,
      cacheDir: opts.cacheDir,
      env,
      sources: [
        dir,
        ...overlayDirs,
        ...contributors.map((contributor) => contributor.source),
        ...(opts.cache?.buildDirectories ?? []),
      ],
    });
  const identities = opts.identities ?? openIdentities();
  // The digest of every directory the key covers, as the key read it, which
  // the build proves against what it compiled.
  const goModReader = SourcePluginWorkspace.createGoModReader(
    goBinary,
    opts.pluginName,
    env,
    opts.goModReaders,
    identities,
    opts.baseDir,
  );
  // Native observations taken since the last reading of the toolchain. The
  // checks that follow before another reading (a workspace recall, the
  // workspace key, a cache hit and a binary found under the lock) compare
  // against them instead of observing the same unchanged toolchain again; a
  // reading or a wait starts a new map.
  let settled = new Map<string, string>();
  let workspaceEnvironment = {
    matchesSource: true,
    qualified: true,
    witness: environmentWitness,
  };
  const renewEnvironment = () => {
    settled = new Map();
    return PluginBuildEnvironmentWitness.renew(
      [environmentWitness, workspaceEnvironment.witness],
      () => {
        // The clock references of the first store are older than the link, so
        // only a store opened now can keep what it reads.
        const witness: PluginBuildEnvironmentWitness.Record = new Map();
        return readPluginBuildEnvironment(
          goBinary,
          dir,
          env,
          witness,
          openIdentities(),
          undefined,
          opts.baseDir,
        ) === environmentDigests.get(path.resolve(dir))
          ? witness
          : undefined;
      },
    );
  };
  let keyedReplacements: readonly IPluginModuleReplaceDirectory[] = [];
  const originKey = computeCacheKey({
    contributors,
    packageOwnership: opts.packageOwnership,
    dir,
    entry,
    env,
    environmentWitness,
    goModReader: {
      // Keying reads the environment before asking Go to interpret local
      // replacements. A moved toolchain ends the epoch before that second
      // Go read can observe a different launcher. A manifest whose syntax is
      // already known starts no Go, and the finished key is checked anyway, so
      // only a read that does start Go observes the toolchain here.
      read: (directory, diagnosticPlugin) =>
        goModReader.read(directory, diagnosticPlugin, () =>
          requireBuildEnvironment(
            environmentWitness,
            opts.pluginName,
            "key-module-reading",
            renewEnvironment,
          ),
        ),
    },
    filesystem: opts.filesystem,
    goBinary,
    identities,
    onReplacements: (rows) => {
      keyedReplacements = rows;
      opts.onReplacements?.(dir, rows);
    },
    overlayDirs,
    projectRoot: opts.baseDir,
    environmentDigests,
    environmentWitnesses,
    sourceDigests,
    ttscVersion: opts.buildLabel ?? opts.ttscVersion,
    tsgoVersion: opts.tsgoVersion,
  });
  OwnedSynchronousProcess.checkpoint();
  const unchanged = buildEnvironmentHolds(
    environmentWitness,
    "key-created",
    renewEnvironment,
    settled,
  );
  if (process.env.TTSC_E2E_TRACE) {
    E2ETrace.capabilityResolution("plugin-build-environment-key-created", {
      pluginName: opts.pluginName,
      goBinary,
      key: originKey,
      dir,
      entry,
      sourceDigestsJson: JSON.stringify({
        ...Object.fromEntries(opts.sourceDigests ?? []),
        ...Object.fromEntries(sourceDigests.pending),
      }),
      overlayDirsJson: JSON.stringify(overlayDirs),
      contributorNamesJson: JSON.stringify(
        contributors.map((contributor) => contributor.name),
      ),
      unchanged,
    });
  }
  if (!unchanged) throw pluginBuildEnvironmentChanged(opts.pluginName);
  const cache =
    opts.cache ??
    new SourceBuildCachePreparation({
      cacheDir: opts.cacheDir,
      env,
      projectRoot: opts.baseDir,
    });
  const admit = () =>
    cache.admitSources(opts.sourceDigests, sourceDigests.pending);
  let paths = admit();
  let preparedDirectory: string | undefined;
  let taskFailure: { error: unknown } | undefined;
  try {
    let key = originKey;
    let environment = environmentDigests.get(path.resolve(dir));
    if (!GoWorkspaceEnvironment.canUseOrigin(env, environmentWitness)) {
      const originQualified =
        PluginBuildEnvironmentWitness.hasToolchainProof(environmentWitness);
      // The binary key carries the module's Go reading, which keys the whole
      // environment; the workspace adds only what can make it select another
      // toolchain (samchon/ttsc#1951).
      const identity = [
        "binary",
        originKey,
        goBinary,
        goToolchainVariables(env),
      ];
      const kept = GoWorkspaceEnvironment.recall(identities, identity, settled);
      let workspace = kept;
      let freshWorkspace:
        | ReturnType<typeof GoWorkspaceEnvironment.observe>
        | undefined;
      let qualified = true;
      let local = true;
      if (workspace === undefined) {
        preparedDirectory = createProjectTempDirectory(
          `ttsc-plugin-${originKey}-`,
          opts.baseDir,
          [dir, ...overlayDirs, ...contributors.map((input) => input.source)],
        );
        prepareSourceWorkspace(
          {
            projectRoot: opts.baseDir,
            contributors,
            dir,
            entry,
            env,
            goBinary,
            goModReader,
            keyedDigests: sourceDigests,
            keyedReplacements,
            overlayDirs,
            pluginName: opts.pluginName,
          },
          preparedDirectory,
        );
        // The observation replaces earlier readings with its final checks.
        // Share those with key validation and publication below (#3264).
        const observed = GoWorkspaceEnvironment.observe({
          currentReadings: settled,
          directory: preparedDirectory,
          env,
          filesystem: opts.filesystem,
          goBinary,
          identities,
          projectRoot: opts.baseDir,
        });
        workspace = observed;
        freshWorkspace = observed;
        // Whether its paths still hold is asked below, with every other one,
        // where a link that landed meanwhile is told from a change.
        qualified = PluginBuildEnvironmentWitness.hasToolchainProof(
          observed.witness,
        );
        local = observed.replayable;
      }
      PluginBuildEnvironmentWitness.join(environmentWitness, workspace.witness);
      const sourceEnvironment = environment;
      environment = qualified ? workspace.value : undefined;
      const sameEnvironment = workspace.value === sourceEnvironment;
      workspaceEnvironment = {
        matchesSource: originQualified && qualified && local && sameEnvironment,
        qualified,
        witness:
          preparedDirectory === undefined
            ? environmentWitness
            : GoWorkspaceEnvironment.externalWitness(
                preparedDirectory,
                environmentWitness,
                env,
              ),
      };
      retainRecoveryWitness?.(workspaceEnvironment.witness);
      requireBuildEnvironment(
        environmentWitness,
        opts.pluginName,
        "workspace-key-created",
        renewEnvironment,
        settled,
      );
      if (preparedDirectory !== undefined && freshWorkspace !== undefined)
        GoWorkspaceEnvironment.remember(
          identities,
          identity,
          preparedDirectory,
          freshWorkspace,
          settled,
        );
      key = GoWorkspaceEnvironment.binaryKey(
        originKey,
        sourceEnvironment,
        workspace.value,
        qualified,
      );
    }
    OwnedSynchronousProcess.checkpoint();
    if (paths !== cache.select()) paths = admit();
    const {
      managed: managePluginCache,
      managesGoBuildCache: manageGoBuildCache,
      pluginRoot,
    } = cache.prepare();
    const cacheDir = path.join(pluginRoot, key);
    // After taking a lease the build cannot switch to another root. Check
    // the selected children again after a wait or a Go command (#3195).
    const validatePlacement = (after?: "untracked" | "wait"): void => {
      // Cache helpers and lease acquisition bypass Go's command counter.
      if (after === "untracked") cache.forget();
      if (cache.select() === paths) return;
      const current = admit();
      if (
        current.pluginRoot !== paths.pluginRoot ||
        current.goBuildRoot !== paths.goBuildRoot
      )
        throw new Error("ttsc: plugin cache moved during the build");
      // A wait can also end with a removed entry, which the next acquisition
      // recreates. An existing entry must still belong to this root.
      validatePluginCacheEntry(
        pluginRoot,
        cacheDir,
        managePluginCache,
        after === "wait",
      );
      paths = current;
    };
    // The cache can be removed at any time. A root of ttsc's own that had to be
    // created again has lost its marker, so it is prepared anew (#2813).
    const createEntry = (): void => {
      if (createPluginCacheEntry(pluginRoot, key, managePluginCache)) {
        cache.forget();
        validatePlacement();
        cache.prepare();
      }
    };
    createEntry();
    const binaryName = process.platform === "win32" ? "plugin.exe" : "plugin";
    const binaryPath = path.join(cacheDir, binaryName);
    OwnedSynchronousProcess.checkpoint();
    if (
      PluginBinaryUse.published(binaryPath) &&
      PluginBinaryUse.holds(cacheDir)
    ) {
      requireBuildEnvironment(
        environmentWitness,
        opts.pluginName,
        "cache-hit",
        renewEnvironment,
        settled,
      );
      validatePlacement();
      OwnedSynchronousProcess.checkpoint();
      E2ETrace.capabilityResolution("plugin-build-cache-admission", {
        pluginName: opts.pluginName,
        key,
        cacheDir,
        binaryPath,
        outcome: "held-binary",
      });
      touchCacheEntry(cacheDir);
      return {
        binary: binaryPath,
        workspaceEnvironment,
        currentReadings: settled,
      };
    }
    const label = opts.label ?? "source plugin";
    const quiet = opts.quiet === true;
    let compiled = false;
    const built = buildUnderPluginLock({
      cacheDir,
      binaryPath,
      lockInfo: {
        label,
        pluginName: opts.pluginName,
        quiet,
      },
      validateAdoption: () => {
        requireBuildEnvironment(
          environmentWitness,
          opts.pluginName,
          "lock-adoption",
          renewEnvironment,
          settled,
        );
        validatePlacement();
      },
      touch: () => touchCacheEntry(cacheDir),
      wait: (request) => {
        // The other builder can hold the lock for as long as a compile takes.
        // Only this ends the observations: a binary found under a lock taken at
        // once is admitted by the check just made (#2776).
        cache.forget();
        settled = new Map();
        const result = (opts.wait ?? waitForPluginBinary)(request);
        validatePlacement("wait");
        return result;
      },
      createEntry,
      onReleaseFailure: (failure) => {
        if (failure instanceof PluginBuildEnvironmentChangedError)
          failure.retryable = false;
      },
      build: (captureDirectory, requireLease) => {
        OwnedSynchronousProcess.checkpoint();
        compiled = true;
        E2ETrace.capabilityResolution("plugin-build-cache-admission", {
          pluginName: opts.pluginName,
          key,
          cacheDir,
          binaryPath,
          outcome: "compile-owned",
        });
        return compileSourcePlugin({
          binaryPath,
          requireLease,
          validatePlacement,
          projectRoot: opts.baseDir,
          cacheDir,
          captureDirectory,
          contributors,
          packageOwnership: opts.packageOwnership,
          dir,
          entry,
          env,
          environment,
          environmentWitness,
          renewEnvironment,
          goBinary,
          goModReader,
          normalizeGoToolPermissions: compiler.bundled,
          key,
          keyedDigests: sourceDigests,
          keyedReplacements,
          label,
          goBuildCacheRoot: paths.goBuildRoot,
          manageGoBuildCache,
          manageArtifacts: managePluginCache,
          overlayDirs,
          pluginName: opts.pluginName,
          quiet,
          preparedDirectory,
          claimPreparedDirectory: () => {
            preparedDirectory = undefined;
          },
          selections: opts.selections,
          source,
          artifactRoot: path.join(
            paths.root,
            SourceBuildCacheLayout.PACKAGE_ARTIFACTS_DIRNAME,
          ),
          ttscVersion: opts.ttscVersion,
        });
      },
    });
    OwnedSynchronousProcess.checkpoint();
    E2ETrace.capabilityResolution("plugin-build-cache-admission", {
      pluginName: opts.pluginName,
      key,
      cacheDir,
      binaryPath,
      outcome: compiled ? "compile-returned" : "lock-adopted",
    });
    if (managePluginCache && compiled) {
      // The pre-build daily pass cannot account for the binary this cold build
      // just published. Count it after publication, once this process has released
      // its per-key build lock; only a full cache is collected. A process that adopted a
      // binary already published adds nothing to account for; its producer ran
      // this pass. Running it on every adoption walked the whole plugin cache in
      // each warm process (samchon/ttsc#1852).
      OwnedSynchronousProcess.checkpoint();
      prunePluginCacheRoot(pluginRoot, { added: cacheDir });
    }
    // A waiter starts a fresh batch before validating adoption. A compiler
    // can change the very inputs it read, so never lend its pre-build batch.
    return {
      binary: built,
      workspaceEnvironment,
      currentReadings: compiled ? undefined : settled,
    };
  } catch (error) {
    taskFailure = { error };
    throw error;
  } finally {
    if (preparedDirectory !== undefined)
      releaseSourceWorkspace(preparedDirectory, taskFailure);
  }
}

/**
 * A rejected toolchain epoch whose owned build can be attempted again only
 * after cleanup. Other failures never acquire this retry authority.
 *
 * The subtype separates strict witness failure from source, native compiler and
 * filesystem failures. It does not authorize reuse of changed output; cleanup
 * can revoke retry permission without replacing the original error. Native
 * observation remains with witness and cleanup owners, and the build owner
 * chooses the bounded algorithm and owns this call-local error.
 */
class PluginBuildEnvironmentChangedError extends Error {
  /** A cleanup failure revokes permission to start another epoch. */
  retryable = true;
}

function pluginBuildEnvironmentChanged(
  pluginName: string,
): PluginBuildEnvironmentChangedError {
  return new PluginBuildEnvironmentChangedError(
    `ttsc: the Go toolchain of plugin "${pluginName}" changed while it ` +
      `was being built, so the binary was not cached under the key of its ` +
      `earlier toolchain. Build again once the change is complete.`,
  );
}

/**
 * Whether the build still belongs to the toolchain its key was read from.
 *
 * `renew` reads the toolchain again where only change times moved, and an equal
 * reading decides. A link that lands while it is taken proves nothing against
 * it, so no number of links to a file it covers ends an epoch. Files of another
 * toolchain that the generated workspace alone selects are not covered, and a
 * link to one of them does end it.
 *
 * An edit made during that reading publishes no wrong binary. While the build
 * goes on, the next check finds it. No check follows a cache hit, an adoption
 * or publication, but there the binary already exists and belongs to the
 * content just read, as it would if the edit came right after.
 *
 * `settled` shares native observations taken since the last reading of the
 * toolchain; omit it after a reading.
 */
function buildEnvironmentHolds(
  witness: PluginBuildEnvironmentWitness.Record,
  observation: string,
  renew: () => boolean,
  settled?: Map<string, string>,
): boolean {
  return (
    PluginBuildEnvironmentWitness.holds(witness, observation, settled) ||
    renew()
  );
}

/** Throw when the build's toolchain moved (`buildEnvironmentHolds`). */
function requireBuildEnvironment(
  witness: PluginBuildEnvironmentWitness.Record,
  pluginName: string,
  observation: string,
  renew: () => boolean,
  settled?: Map<string, string>,
): void {
  if (!buildEnvironmentHolds(witness, observation, renew, settled))
    throw pluginBuildEnvironmentChanged(pluginName);
}

const CONTRIBUTIONS_FILE_NAME = "ttsc_contributions.go";

const CONTRIB_DIRNAME = "contrib";

/** Prepare the actual generated Go workspace before its environment is read. */
function prepareSourceWorkspace(
  opts: Pick<
    Parameters<typeof compileSourcePlugin>[0],
    | "contributors"
    | "dir"
    | "entry"
    | "env"
    | "goBinary"
    | "goModReader"
    | "keyedDigests"
    | "keyedReplacements"
    | "overlayDirs"
    | "pluginName"
    | "projectRoot"
  >,
  scratchDir: string,
): void {
  copyKeyedSource(opts.dir, scratchDir, opts.keyedDigests, opts.pluginName);
  const replacements = pluginModuleReplaceDirectories(
    { moduleRoot: opts.dir, manifestDirectory: scratchDir },
    opts.env,
    opts.goBinary,
    opts.goModReader,
  );
  // A digest from a different build of this load cannot authorize a
  // substitution. Check the entire selection, including absent directives.
  if (!isDeepStrictEqual(replacements, opts.keyedReplacements))
    throw new Error(
      `ttsc: plugin "${opts.pluginName}" replacements changed while copying ${opts.dir}`,
    );
  OwnedSynchronousProcess.checkpoint();
  // Every source the build would otherwise read in place, an overlay and
  // each replace target outside the module, is copied and proven against the
  // key before Go reads it, as the module and its contributors are: a check
  // after the build cannot tell a source that held still from one that
  // changed and changed back while Go was reading it.
  const directories = [...opts.overlayDirs];
  for (const row of replacements)
    if (row.moduleRelative === undefined) directories.push(row.directory);
  const external = snapshotExternalSources(
    scratchDir,
    directories,
    opts.keyedDigests,
    opts.pluginName,
  );
  OwnedSynchronousProcess.checkpoint();
  anchorReplaceDirectories(
    replacements.map((replacement) => ({
      ...replacement,
      directory:
        replacement.moduleRelative === undefined
          ? external.get(path.resolve(replacement.directory))!
          : path.join(scratchDir, replacement.moduleRelative),
    })),
    scratchDir,
    opts.goBinary,
    opts.env,
    opts.projectRoot,
    opts.pluginName,
  );
  const goModReader = opts.goModReader;
  OwnedSynchronousProcess.checkpoint();
  if (opts.contributors.length > 0) {
    mergeContributors({
      contributors: opts.contributors,
      entry: opts.entry,
      goModReader,
      keyedDigests: opts.keyedDigests,
      pluginName: opts.pluginName,
      scratchDir,
    });
  }
  // The compiler source the project declared is admitted as the copy the
  // build compiles, never as the directory the variable names.
  const compilerSource = SourcePluginWorkspace.compilerSource(opts.env);
  SourcePluginWorkspace.writeGoWork(
    scratchDir,
    opts.overlayDirs.map((directory) => external.get(path.resolve(directory))!),
    opts.goBinary,
    opts.pluginName,
    opts.env,
    goModReader,
    compilerSource === undefined ? undefined : external.get(compilerSource),
    opts.projectRoot,
  );
  OwnedSynchronousProcess.checkpoint();
}

/** Run the actual `go build` and publish the binary; assumes the lock is held. */
function compileSourcePlugin(opts: {
  artifactRoot: string;
  binaryPath: string;
  requireLease: () => void;
  validatePlacement: (after?: "untracked") => void;
  projectRoot: string;
  cacheDir: string;
  captureDirectory: string;
  contributors: readonly ITtscBuildContributor[];
  packageOwnership?: readonly {
    entry: string;
    kind: "executable" | "linked";
  }[];
  dir: string;
  entry: string;
  env: NodeJS.ProcessEnv;

  /** Environment digest of the workspace, when it can be proven. */
  environment: string | undefined;

  /** The toolchain paths the key read, with their metadata at that read. */
  environmentWitness: PluginBuildEnvironmentWitness.Record;

  /**
   * Reads the toolchain again after only change times moved, and carries the
   * witness over when the reading is the one the key has
   * (`PluginBuildEnvironmentWitness.renew`).
   */
  renewEnvironment: () => boolean;

  goBinary: string;
  goBuildCacheRoot: string;
  manageGoBuildCache: boolean;
  manageArtifacts: boolean;
  normalizeGoToolPermissions: boolean;
  preparedDirectory?: string;
  claimPreparedDirectory?: () => void;
  goModReader: SourcePluginWorkspace.GoModReader;
  key: string;

  /** The digest of every directory the key covers, as the key read it. */
  keyedDigests: Pick<ReadonlyMap<string, string>, "get">;

  /** The replacement directives and physical targets selected for this key. */
  keyedReplacements: readonly IPluginModuleReplaceDirectory[];

  label: string;
  overlayDirs: readonly string[];
  pluginName: string;
  quiet: boolean;
  selections?: ReadonlyMap<string, NativeSourcePackages.Package>;
  source: string;
  ttscVersion: string;
}): string {
  OwnedSynchronousProcess.checkpoint();
  if (!opts.quiet) {
    const extra =
      opts.contributors.length === 0
        ? ""
        : ` + ${opts.contributors.length} contributor(s): ${opts.contributors
            .map((c) => c.name)
            .join(", ")}`;
    process.stderr.write(
      `ttsc: building ${opts.label} "${opts.pluginName}" from ${opts.source}${extra} ` +
        `(a cold Go cache can take several minutes) ` +
        `See https://ttsc.dev/docs/ttsc/compile#plugin-cache to persist it across builds.\n`,
    );
  }

  const scratchDir =
    opts.preparedDirectory ??
    createProjectTempDirectory(`ttsc-plugin-${opts.key}-`, opts.projectRoot, [
      opts.dir,
      ...opts.overlayDirs,
      ...opts.contributors.map((input) => input.source),
    ]);
  let taskFailure: { error: unknown } | undefined;
  try {
    opts.claimPreparedDirectory?.();
    OwnedSynchronousProcess.checkpoint();
    if (opts.preparedDirectory === undefined)
      prepareSourceWorkspace(opts, scratchDir);
    opts.validatePlacement();
    const scratchBinaryName =
      process.platform === "win32" ? ".ttsc-plugin.exe" : ".ttsc-plugin";
    // A Go override redirects objects only. Package preparation, the helper
    // and the collector still share the workspace's coordination records.
    const useArtifacts =
      opts.manageArtifacts &&
      SidecarEnvironment.read(opts.env, "TTSC_PACKAGE_ARTIFACTS") === "1" &&
      !SidecarEnvironment.read(opts.env, "GOCACHEPROG") &&
      SidecarEnvironment.read(opts.env, "TTSC_PACKAGE_ARTIFACT_RECORD_DIR") ===
        undefined;
    const needsWorkspaceLease = opts.manageGoBuildCache || useArtifacts;
    const coordinationRoot =
      useArtifacts && !opts.manageGoBuildCache
        ? path.join(
            path.dirname(opts.artifactRoot),
            SourceBuildCacheLayout.GO_BUILD_CACHE_DIRNAME,
          )
        : opts.goBuildCacheRoot;
    let attemptedLeaseRoot: string | undefined;
    let publisherRecording: ReturnType<typeof SourcePackageArtifacts.record> =
      null;
    // Receipt removal and pruning run even on failure. Refuse both on a
    // redirect without replacing the original command error (#3335).
    let preparing = true;
    const maintenance: { error?: unknown } = {};
    const canMaintain = (): boolean => {
      if ("error" in maintenance) return false;
      try {
        // A helper can throw before its result reaches the placement check.
        opts.validatePlacement(preparing ? "untracked" : undefined);
        return true;
      } catch (error) {
        maintenance.error = error;
        return false;
      }
    };
    try {
      withGoBuildCacheLease(
        coordinationRoot,
        needsWorkspaceLease,
        (canonicalLeaseRoot) => {
          OwnedSynchronousProcess.checkpoint();
          attemptedLeaseRoot = canonicalLeaseRoot;
          requireBuildEnvironment(
            opts.environmentWitness,
            opts.pluginName,
            "go-starting",
            opts.renewEnvironment,
          );
          if (process.env.TTSC_E2E_TRACE) {
            E2ETrace.capabilityResolution(
              "plugin-build-environment-go-starting",
              {
                pluginName: opts.pluginName,
                goBinary: opts.goBinary,
                unchanged: true,
              },
            );
          }
          opts.validatePlacement(needsWorkspaceLease ? "untracked" : undefined);
          const { recording, artifacts, env } = SourcePackageArtifacts.forBuild(
            {
              artifactRoot: opts.artifactRoot,
              cwd: scratchDir,
              entry: opts.entry,
              env: opts.env,
              goBinary: opts.goBinary,
              goBuildCacheRoot: opts.manageGoBuildCache
                ? canonicalLeaseRoot
                : opts.goBuildCacheRoot,
              key: opts.key,
              pluginName: opts.pluginName,
              projectRoot: opts.projectRoot,
              quiet: opts.quiet,
              ttscVersion: opts.ttscVersion,
              validatePlacement: opts.validatePlacement,
            },
            (env) => {
              if (opts.packageOwnership === undefined) return;
              const observations =
                selectedPackages(opts, opts.packageOwnership) ??
                NativeSourcePackages.read({
                  cwd: scratchDir,
                  entries: opts.packageOwnership.map((input) => input.entry),
                  env,
                  goBinary: opts.goBinary,
                  pluginName: opts.pluginName,
                  projectRoot: opts.projectRoot,
                });
              opts.packageOwnership.forEach((input, index) => {
                NativeSourcePackages.kind(
                  observations[index]!,
                  `${opts.pluginName} ${input.entry}`,
                  input.kind,
                );
              });
            },
          );
          publisherRecording = recording;
          preparing = false;
          try {
            runGoBuild(
              scratchDir,
              opts.entry,
              scratchBinaryName,
              opts.pluginName,
              opts.goBinary,
              env,
              opts.normalizeGoToolPermissions,
              opts.captureDirectory,
              opts.projectRoot,
              recording?.actionGraph,
            );
          } finally {
            if (artifacts?.usageReceiptPath !== undefined && canMaintain())
              SourcePackageArtifacts.reportUsage(
                artifacts,
                opts.pluginName,
                opts.quiet,
              );
          }
          OwnedSynchronousProcess.checkpoint();
          if (process.env.TTSC_E2E_TRACE) {
            E2ETrace.capabilityResolution(
              "plugin-build-environment-go-returned",
              {
                pluginName: opts.pluginName,
                goBinary: opts.goBinary,
                unchanged: PluginBuildEnvironmentWitness.holds(
                  opts.environmentWitness,
                  "go-returned",
                ),
              },
            );
          }
        },
      );
    } finally {
      if (
        !OwnedSynchronousProcess.cancelled() &&
        SourceNativeRetirement.canRelease() &&
        needsWorkspaceLease &&
        attemptedLeaseRoot !== undefined &&
        canMaintain()
      ) {
        // The daily pre-build pass cannot see objects the build is about to
        // add, including objects left behind by a failed compile. Enforce the
        // size policy after every actual cold-build attempt so churn cannot
        // grow the cache unchecked behind a fresh daily marker. Cancellation
        // still releases the lease and scratch, but admits no new maintenance.
        if (opts.manageGoBuildCache)
          pruneGoBuildCacheRoot(attemptedLeaseRoot, { grown: true });
        prunePackageArtifactRoot(
          attemptedLeaseRoot,
          opts.artifactRoot,
          undefined,
          {
            // Only a build that asks for package artifacts can have added some.
            force: useArtifacts,
            external: opts.manageGoBuildCache
              ? undefined
              : { project: opts.projectRoot, objects: opts.goBuildCacheRoot },
          },
        );
      }
    }
    if ("error" in maintenance) throw maintenance.error;
    // The toolchain was read for the key before the lock wait and the build,
    // and Go ran it by path. Every path the key's environment read must still
    // hold the metadata it was read with, or the binary may be another
    // toolchain's. Where only the change time moved, as it does with every new
    // hard link into a package store, the reading is taken again and its
    // content decides. A tool that was changed and changed back since the key
    // was read, with its size and modification time restored, looks like such a
    // link and is accepted.
    if (
      !buildEnvironmentHolds(
        opts.environmentWitness,
        "publication",
        opts.renewEnvironment,
      )
    ) {
      E2ETrace.capabilityResolution(
        "plugin-build-environment-publication-refused",
        {
          pluginName: opts.pluginName,
          goBinary: opts.goBinary,
          GOTOOLCHAIN: opts.env?.GOTOOLCHAIN,
          GOROOT: opts.env?.GOROOT,
          GOENV: opts.env?.GOENV,
          GOFLAGS: opts.env?.GOFLAGS,
          CGO_ENABLED: opts.env?.CGO_ENABLED,
          CC: opts.env?.CC,
          CXX: opts.env?.CXX,
        },
      );
      throw pluginBuildEnvironmentChanged(opts.pluginName);
    }
    opts.validatePlacement();
    if (publisherRecording !== null) {
      SourcePackageArtifacts.seal(publisherRecording);
      opts.validatePlacement("untracked");
    }
    const builtBinary = path.join(scratchDir, scratchBinaryName);
    OwnedSynchronousProcess.checkpoint();
    publishBuiltBinary(builtBinary, opts.binaryPath, opts.requireLease);
    opts.requireLease();
    pruneOrphanPendingBinaries(opts.binaryPath);
    touchCacheEntry(opts.cacheDir);
    return opts.binaryPath;
  } catch (error) {
    taskFailure = { error };
    throw error;
  } finally {
    releaseSourceWorkspace(scratchDir, taskFailure);
  }
}

/**
 * Reuse the load's selections in ownership order. The first miss sends the
 * whole batch to Go, so no later selection can save a command.
 *
 * The copy was proven against the digests asked for here, and publication
 * refuses a toolchain that moved since the environment was read, so Go would
 * answer the same again (samchon/ttsc#2779).
 */
function selectedPackages(
  opts: Pick<
    Parameters<typeof compileSourcePlugin>[0],
    "contributors" | "dir" | "environment" | "keyedDigests" | "selections"
  >,
  ownership: readonly { entry: string }[],
): NativeSourcePackages.Package[] | undefined {
  const { environment, selections } = opts;
  if (environment === undefined || selections === undefined) return undefined;
  const module = opts.keyedDigests.get(path.resolve(opts.dir));
  if (module === undefined) return undefined;
  const sources = new Map<string, string>();
  for (const { name, source } of opts.contributors)
    sources.set(`./${CONTRIB_DIRNAME}/${name}`, source);
  const selected: NativeSourcePackages.Package[] = [];
  for (const { entry } of ownership) {
    const source = sources.get(entry);
    const linked =
      source === undefined ? null : opts.keyedDigests.get(path.resolve(source));
    if (linked === undefined) return undefined;
    const found = selections.get(
      NativeSourcePackages.selectionKey({ module, entry, linked, environment }),
    );
    if (found === undefined) return undefined;
    selected.push(found);
  }
  return selected;
}

/** Remove an owned workspace, unless a lost command may still read it. */
function releaseSourceWorkspace(
  scratchDir: string,
  taskFailure?: { error: unknown },
): void {
  OwnedTempDirectory.forget(scratchDir);
  SourceNativeRetirement.release(
    () =>
      fs.rmSync(scratchDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }),
    taskFailure,
  );
}

/**
 * Copy every contributor's Go source into a sub-package of the host module and
 * synthesize a blank-import file alongside the host's entry package so each
 * contributor's `init()` runs before `main`.
 *
 * - Sources land at `<scratch>/<CONTRIB_DIRNAME>/<name>/` (recursive copy with
 *   the same pruning rules used for the host source).
 * - The entry directory receives `<CONTRIBUTIONS_FILE_NAME>` containing one
 *   blank-import per contributor. The host's module path is read from the
 *   materialized go.mod, so the import path is always correct for the host
 *   plugin's actual module declaration.
 * - Contributors that ship their own `go.mod` are rejected — the design relies on
 *   the contributor living inside the host's module so that workspace overlay
 *   rules and the host's dependency declarations govern module resolution. This
 *   is a module-ownership rule, not a sandbox preventing arbitrary imports or
 *   proving dependency content from the manifest alone.
 */
function mergeContributors(opts: {
  contributors: readonly ITtscBuildContributor[];
  entry: string;
  goModReader: SourcePluginWorkspace.GoModReader;
  keyedDigests: Pick<ReadonlyMap<string, string>, "get">;
  pluginName: string;
  scratchDir: string;
}): void {
  const hostModulePath = opts.goModReader.read(opts.scratchDir).modulePath;
  if (hostModulePath === null || hostModulePath === "") {
    throw new Error(
      `ttsc: plugin "${opts.pluginName}" cannot accept contributors because its module ` +
        `root has no resolvable go.mod module path`,
    );
  }
  const contribRoot = path.join(opts.scratchDir, CONTRIB_DIRNAME);
  // Refuse to merge when the host plugin's own source already owns a
  // `contrib/` directory. We'd otherwise silently merge contributor
  // files into a pre-populated host package and ship a hybrid binary
  // whose contents nobody declared. Loud failure is the only safe
  // option — the host plugin must rename its directory or the
  // contributor system must use a different sub-package root.
  if (fs.existsSync(contribRoot)) {
    throw new Error(
      `ttsc: plugin "${opts.pluginName}" already ships a ${CONTRIB_DIRNAME}/ directory in its source; ` +
        `contributor merge would silently overwrite. Rename the host plugin's directory to a different name.`,
    );
  }
  fs.mkdirSync(contribRoot, { recursive: true });
  // Sort contributors by name so the synthesized `ttsc_contributions.go`
  // emits blank imports in a deterministic order independent of
  // declaration order. The cache key is already sort-stable
  // (`computeCacheKey` sorts contributors by name), so without this
  // matching sort the SAME cache key could correspond to two distinct
  // binaries whose `init()` sequence across contributors differs by
  // import order.
  const sortedContributors = [...opts.contributors].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const imports: string[] = [];
  for (const contributor of sortedContributors) {
    OwnedSynchronousProcess.checkpoint();
    SourcePluginAdmission.requireContributorPackage(
      opts.pluginName,
      contributor,
    );
    const target = path.join(contribRoot, contributor.name);
    if (fs.existsSync(target)) {
      // Defensive: validatePluginContributors already rejects duplicate
      // names, and the contribRoot-existence guard above blocks the
      // host plugin from pre-shipping a `contrib/` directory. Reaching
      // this branch implies an upstream contract break. Fail loud
      // rather than overwrite.
      throw new Error(
        `ttsc: plugin "${opts.pluginName}" contributor "${contributor.name}" target ${target} already exists; ` +
          `contributor names must be unique within one plugin build`,
      );
    }
    copyKeyedSource(
      contributor.source,
      target,
      opts.keyedDigests,
      opts.pluginName,
    );
    imports.push(`${hostModulePath}/${CONTRIB_DIRNAME}/${contributor.name}`);
  }
  const entryDir = path.resolve(opts.scratchDir, opts.entry);
  fs.mkdirSync(entryDir, { recursive: true });
  const contributionsPath = path.join(entryDir, CONTRIBUTIONS_FILE_NAME);
  // Same reasoning as the contribRoot guard: when entry resolves to the
  // module root (`entry === "."`), entryDir == scratchDir and a
  // pre-existing `ttsc_contributions.go` from the host plugin's own
  // source would be silently overwritten by the generator below.
  if (fs.existsSync(contributionsPath)) {
    throw new Error(
      `ttsc: plugin "${opts.pluginName}" already ships ${CONTRIBUTIONS_FILE_NAME} in its entry package; ` +
        `that filename is reserved for the contributor blank-import generator. Rename the host's file.`,
    );
  }
  writeContributionsFile(contributionsPath, imports);
}

function writeContributionsFile(filePath: string, imports: string[]): void {
  const importLines = imports
    .map((spec) => `\t_ ${JSON.stringify(spec)}`)
    .join("\n");
  const body = `// Code generated by ttsc — DO NOT EDIT.
//
// This file is synthesized by ttsc's plugin builder when the host plugin
// descriptor declares "contributors". The blank imports below pull each
// contributor sub-package into the build so its init() runs before main.

package main

import (
${importLines}
)
`;
  fs.writeFileSync(filePath, body, "utf8");
}

/**
 * Copy the built binary into its cache entry by one rename. Its contents are
 * flushed first: a cache hit trusts the published name, and a power loss could
 * otherwise keep the name of a file whose contents were never written.
 */
function publishBuiltBinary(
  builtBinary: string,
  binaryPath: string,
  requireLease: () => void,
): void {
  OwnedSynchronousProcess.checkpoint();
  // Neither the compiler nor a long copy holds the destination directory
  // open. A new directory at the same path needs its own lease (#3365).
  requireLease();
  const pending = `${binaryPath}.${process.pid}.${Date.now()}-${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
  let published = false;
  try {
    fs.copyFileSync(builtBinary, pending);
    requireLease();
    if (process.platform !== "win32") {
      fs.chmodSync(pending, 0o755);
    }
    const descriptor = fs.openSync(pending, "r+");
    try {
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    OwnedSynchronousProcess.checkpoint();
    requireLease();
    try {
      fs.renameSync(pending, binaryPath);
      published = true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        (code === "EEXIST" || code === "EPERM" || code === "EACCES") &&
        PluginBinaryUse.published(binaryPath)
      ) {
        return;
      }
      throw error;
    }
  } finally {
    // Copy and permission failures can leave the same pending entry as a
    // failed rename. Cleanup is best-effort so it preserves the build error.
    if (!published)
      try {
        requireLease();
        fs.rmSync(pending, { force: true });
      } catch {}
  }
}

function pruneOrphanPendingBinaries(binaryPath: string): void {
  // Only sweep pending files owned by THIS process. Concurrent ttsc
  // invocations (two `ttsc --watch` shells against the same project)
  // may have their own `<binary>.<their-pid>.*.tmp` mid-flight, and
  // deleting them would race their renameSync into ENOENT.
  try {
    const dir = path.dirname(binaryPath);
    const prefix = `${path.basename(binaryPath)}.${process.pid}.`;
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(prefix) && name.endsWith(".tmp")) {
        fs.rmSync(path.join(dir, name), { force: true });
      }
    }
  } catch {
    // Best-effort; never mask the underlying publish outcome.
  }
}

function resolveSourceBuildTarget(opts: {
  source: string;
  pluginName: string;
  baseDir: string;
}): {
  dir: string;
  entry: string;
  source: string;
} {
  const source = path.isAbsolute(opts.source)
    ? opts.source
    : path.resolve(opts.baseDir, opts.source);
  if (!fs.existsSync(source)) {
    throw new Error(
      `ttsc: plugin "${opts.pluginName}" source does not exist: ${source}`,
    );
  }
  const { entry, moduleRoot } = resolvePluginGoModule(source, opts.pluginName);
  return { dir: moduleRoot, entry, source };
}

/**
 * The path, below a build's scratch directory, of the tree holding its copies
 * of the sources outside the module.
 */
const EXTERNAL_SOURCES_DIRECTORY = path.join(".ttsc", "external");

/**
 * Copy each source directory outside the module into the scratch directory and
 * prove the copy against the key's digest, returning each copy by the directory
 * it was taken from.
 *
 * The copies translate each volume's common source ancestor below one root,
 * omitting unrelated absolute ancestry that can exceed a native cwd limit.
 * Uniform translation preserves relative paths between two of them, such as a
 * driver's `replace` of the shims beside it, still names the copy of what it
 * named. Visit parents first and verify each nested root against the bytes its
 * parent copied. Pruned or linked roots still need their own walk (#3252).
 */
function snapshotExternalSources(
  scratchDir: string,
  directories: readonly string[],
  keyedDigests: Pick<ReadonlyMap<string, string>, "get">,
  pluginName: string,
): Map<string, string> {
  const root = path.join(scratchDir, EXTERNAL_SOURCES_DIRECTORY);
  const copies = createExternalSourceSnapshotLayout(root, directories);
  const nested = { copies, digests: new Map<string, string>() };
  for (const [directory, copy] of [...copies].sort(
    ([a], [b]) => a.length - b.length,
  )) {
    OwnedSynchronousProcess.checkpoint();
    copyKeyedSource(directory, copy, keyedDigests, pluginName, nested);
  }
  return copies;
}

/**
 * Point every `replace` that would escape the copy at its proven target.
 *
 * The build runs in a scratch copy of the module, where `../dep` names a
 * sibling of the copy instead of the module's sibling that `go build` in the
 * module compiles, and an absolute target would be read in place. The copy's
 * `go.mod` is rewritten to the absolute directory of the proven copy through
 * `go mod edit`, Go's own editor of the file. Relative paths that still name
 * the right directory in the copy need no edit.
 */
function anchorReplaceDirectories(
  replacements: readonly IPluginModuleReplaceDirectory[],
  scratchDir: string,
  goBinary: string,
  env: NodeJS.ProcessEnv,
  projectRoot: string,
  pluginName: string,
): void {
  for (const command of goReplacementCommands(replacements)) {
    OwnedSynchronousProcess.checkpoint();
    const result = spawnGoTool(goBinary, command, {
      cwd: scratchDir,
      projectRoot,
      encoding: "utf8",
      env: GoSourceInputs.goBuildEnv(goBinary, undefined, env),
      windowsHide: true,
    });
    OwnedSynchronousProcess.checkpoint();
    if (result.error !== undefined || result.status !== 0)
      throw new Error(
        `ttsc: anchoring the replacements of plugin "${pluginName}" failed: ${
          result.error?.message ?? goCommandFailure(result)
        }`,
      );
  }
}

/**
 * Copy the sources a build compiles and require them to be the ones its key
 * digested.
 *
 * The key reads each source directory before the build, which copies the module
 * and its contributors after any wait for the build lock and snapshots overlays
 * and outside replace targets before Go starts. A source edited in between is
 * built into the binary, which would then be published, permanently, under the
 * key of the state before the edit, and served once the source returned to it.
 * The copy digests its bytes by the rule the key used while it writes them, and
 * a difference publishes nothing.
 *
 * @param source The directory the key covers.
 * @param copy Where the build compiles it.
 * @throws When the two differ, naming the directory.
 */
function copyKeyedSource(
  source: string,
  copy: string,
  keyedDigests: Pick<ReadonlyMap<string, string>, "get">,
  pluginName: string,
  nested?: Parameters<typeof SourcePluginWorkspace.materialize>[2],
): void {
  const keyed = keyedDigests.get(path.resolve(source));
  if (keyed !== undefined) {
    const digest =
      nested?.digests.get(source) ??
      SourcePluginWorkspace.materialize(source, copy, nested);
    OwnedSynchronousProcess.checkpoint();
    if (digest === keyed) return;
  }
  throw new Error(
    `ttsc: plugin "${pluginName}" source ${source} changed while it was being ` +
      `built, so the binary was not cached under the key of its earlier state. ` +
      `Build again once the edit is complete.`,
  );
}

function runGoBuild(
  cwd: string,
  entry: string,
  binaryName: string,
  pluginName: string,
  goBinary: string,
  env: NodeJS.ProcessEnv,
  normalizeGoToolPermissions: boolean,
  captureDirectory: string,
  projectRoot: string,
  actionGraph?: string,
): void {
  OwnedSynchronousProcess.checkpoint();
  ensureExecutableGoToolchain(goBinary, normalizeGoToolPermissions);
  const result = spawnGoTool(
    goBinary,
    [
      "build",
      ...GoSourceInputs.BUILD_FLAGS,
      // The required diagnostics capture doubles as the waiter's observation of
      // actual work. Go emits a package name when it starts compiling it.
      "-v",
      ...(actionGraph ? [`-debug-actiongraph=${actionGraph}`] : []),
      "-o",
      binaryName,
      entry,
    ],
    {
      cwd,
      projectRoot,
      encoding: "utf8",
      env,
      windowsHide: true,
    },
    captureDirectory,
  );
  OwnedSynchronousProcess.checkpoint();
  if (result.error) {
    throw new Error(
      SourcePluginWorkspace.goSpawnFailureMessage(
        `building plugin "${pluginName}"`,
        pluginName,
        goBinary,
        cwd,
        result.error,
      ),
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `ttsc: building plugin "${pluginName}" via "go build" failed:\n${goCommandFailure(result)}`,
    );
  }
}

/** Record that a binary was used, unless a recent use stands for this one. */
function touchCacheEntry(cacheDir: string): void {
  const record = path.join(
    cacheDir,
    SourceBuildCacheLayout.CACHE_LAST_USED_FILE,
  );
  try {
    const now = Date.now();
    const recorded = SourceBuildCacheLayout.readTimestamp(record);
    if (recorded !== null && !CachePrunePolicy.isUseDue(recorded, now)) return;
    fs.mkdirSync(cacheDir, { recursive: true });
    SourceBuildCacheLayout.replaceCacheMetadataFile(record, `${now}\n`);
  } catch {
    // Cache hits must not fail because metadata touch failed.
  }
}

/**
 * Create one content-addressed cache entry without following a leaf alias, and
 * tell whether `root`, or a directory above it, had to be created too.
 */
function createPluginCacheEntry(
  root: string,
  key: string,
  managed: boolean,
): boolean {
  const directory = path.join(root, key);
  const created = fs.mkdirSync(directory, { recursive: true });
  validatePluginCacheEntry(root, directory, managed, false);
  // The answer names the topmost directory that was created.
  return managed && created !== undefined && path.basename(created) !== key;
}

/** Check the key itself after a command or wait, even under a stable root. */
function validatePluginCacheEntry(
  root: string,
  directory: string,
  managed: boolean,
  allowMissing: boolean,
): void {
  const entry = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (entry === undefined && allowMissing) return;
  if (!entry?.isDirectory()) {
    throw new Error(`ttsc: unsafe plugin cache entry: ${directory}`);
  }
  // Only the managed root has already been canonicalized. A caller's explicit
  // root can have an admitted alias, but each key must still be a directory.
  if (!managed) return;
  const physicalDirectory = nativeRealpath(directory);
  if (path.dirname(physicalDirectory) !== root) {
    throw new Error(`ttsc: plugin cache entry escaped its root: ${directory}`);
  }
}
