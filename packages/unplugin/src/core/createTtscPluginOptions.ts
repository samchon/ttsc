import fs from "node:fs";
import path from "node:path";
import type {
  NativeBuildContext,
  UnpluginContextMeta,
  UnpluginOptions,
} from "unplugin";

import type { HostWatchBridge } from "./bridge/HostWatchBridge";
import { MANAGED_PROJECT_RECORDS } from "./bridge/MANAGED_PROJECT_RECORDS";
import { PROJECT_RECORD_DIRECTORY } from "./bridge/PROJECT_RECORD_DIRECTORY";
import { buildHostDeclaresPolling } from "./bridge/buildHostDeclaresPolling";
import {
  resolveConfiguredHostRoot,
  selectBuildHostRoot,
} from "./bridge/buildHostRoot";
import { createBuildWatchFile } from "./bridge/createBuildWatchFile";
import { fallbackToolDirectoryLocation } from "./bridge/fallbackToolDirectoryLocation";
import { hostToolDirectory } from "./bridge/hostToolDirectory";
import { openHostWatchBridge } from "./bridge/openHostWatchBridge";
import { projectSignals } from "./bridge/projectSignals";
import { refreshProjectRecordFiles } from "./bridge/refreshProjectRecordFiles";
import { registerProjectRecord } from "./bridge/registerProjectRecord";
import { createEsbuildOptions } from "./esbuild/createEsbuildOptions";
import { createFarmRecordUpdates } from "./farm/createFarmRecordUpdates";
import { farmPersistentCacheWithoutRecords } from "./farm/farmPersistentCacheWithoutRecords";
import { farmRecordFallback } from "./farm/farmRecordFallback";
import { isTransformTarget } from "./isTransformTarget";
import type { TtscUnpluginOptions } from "./options/TtscUnpluginOptions";
import { resolveOptions } from "./options/resolveOptions";
import type { TtscRollupDelivery } from "./rollup/TtscRollupDelivery";
import { createRollupCachedModuleProof } from "./rollup/createRollupCachedModuleProof";
import { rollupDeliveryOptions } from "./rollup/rollupDeliveryOptions";
import type { TtscTransformResult } from "./transform/TtscTransformResult";
import { createAliasPaths } from "./transform/alias/createAliasPaths";
import type { TtscTransformCache } from "./transform/cache/TtscTransformCache";
import { beginTtscTransformBuild } from "./transform/cache/beginTtscTransformBuild";
import { createBuildSessionLease } from "./transform/cache/createBuildSessionLease";
import { createTtscTransformCache } from "./transform/cache/createTtscTransformCache";
import { declareTtscTransformPolling } from "./transform/cache/declareTtscTransformPolling";
import { resetTtscTransformCache } from "./transform/cache/resetTtscTransformCache";
import { sharedBuildTransformCache } from "./transform/cache/sharedBuildTransformCache";
import { userStateDirectory } from "./transform/filesystem/userStateDirectory";
import { SHARED_COMPILE_STORE } from "./transform/session/SHARED_COMPILE_STORE";
import { readTtscTransformSession } from "./transform/session/readTtscTransformSession";
import { shareTtscTransformCache } from "./transform/session/shareTtscTransformCache";
import { hostDeclaresPolling } from "./transform/tracker/hostDeclaresPolling";
import { transformTtsc } from "./transform/transformTtsc";
import { captureCompilerArguments } from "./transform/tsconfig/captureCompilerArguments";
import { compilerEnvironmentIdentity } from "./transform/tsconfig/compilerEnvironmentIdentity";
import { resolveCompilerEnvironment } from "./transform/tsconfig/resolveCompilerEnvironment";
import { isHostWrapperQuery } from "./transform/utils/isHostWrapperQuery";
import { stripQuery } from "./transform/utils/stripQuery";
import type { TtscProjectRegistration } from "./transform/watch/TtscProjectRegistration";
import type { ViteServeInputWatch } from "./vite/ViteServeInputWatch";
import { createViteBuildLifecycle } from "./vite/createViteBuildLifecycle";
import { createViteServeInputWatch } from "./vite/createViteServeInputWatch";
import { createViteServeWatchHooks } from "./vite/createViteServeWatchHooks";
import { includeViteRollupProjectRecords } from "./vite/includeViteRollupProjectRecords";
import { installViteDependencyScanPlugins } from "./vite/installViteDependencyScanPlugins";
import { TTSC_SOURCE_MAP_STASH } from "./webpack/TTSC_SOURCE_MAP_STASH";
import { compileMovedProjects } from "./webpack/compileMovedProjects";
import { hostProjects } from "./webpack/hostProjects";
import { registerTtscSourceMapLoader } from "./webpack/registerTtscSourceMapLoader";
import { reportCompiledProjectRecords } from "./webpack/reportCompiledProjectRecords";
import { watchProjectRecords } from "./webpack/watchProjectRecords";

const name = "ttsc-unplugin";

/**
 * The compile session this process inherited. Read while the module loads,
 * before `withTtsc` can open one here: a process that opened its own session
 * already shares one generation between its compilers.
 */
const INHERITED_SESSION = readTtscTransformSession();

/**
 * Create the plugin that wires the ttsc transform pipeline into any supported
 * bundler (Vite, Rollup, Rolldown, webpack, Rspack, esbuild, Farm).
 *
 * The factory resolves raw options once, takes one transform cache for the
 * whole plugin instance (the one every build of the process with equal options
 * shares, except for Farm, a Vite server and a watching Vite build, which own
 * theirs), and captures Vite alias configuration via the `vite.configResolved`
 * hook so that path aliases are forwarded to the generated tsconfig overlay. A
 * host with a real `buildStart` opens a delivery pass there and keeps its
 * generation across passes; a watching Vite development server keeps persistent
 * validation instead, because its one `buildStart` spans later HMR edits and so
 * cannot mark a pass, while a dev server configured without a watcher takes the
 * pass lifecycle with them, having declared it will observe no edit at all.
 *
 * Build-host observation belongs to its active watch session. Watch closure
 * retires that bridge before a reused compiler can begin another session with
 * different polling options; the shared generation lease still belongs to the
 * compiler and ends at shutdown.
 *
 * @evidence contracts/common.md#principled-implementation Every host runs through the hooks its own plugin interface publishes, and each boundary is chosen by what that host reports: its command, watch mode, native context and cache ownership.
 * @evidence contracts/common.md#clear-and-simple-design The hooks hold only the session's cache, bridge and pass token; compilation, records, observation and leases stay with the operations they call.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No host method is replaced and no host is recognized by name outside its declared framework; a host that cannot be told apart proves every record.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs state cache, pass and bridge ownership, and the comments at each hook state the host behavior that decides it.
 * @evidence contracts/portability.md#os-neutral-implementation Roots, records and module paths keep their native spelling; polling follows the host's declaration rather than an operating system name.
 * @evidence contracts/performance.md#efficient-algorithms A hook does a fixed number of steps of its own; a build start visits the records of the tool directory only for a host whose cache it cannot answer.
 * @evidence contracts/performance.md#reuse-equivalent-work One generation serves every module of a pass and stays across passes and builds with equal options until its inputs move. A webpack or Rspack compiler in a worker process takes the compile another worker published, and a watching session the one an earlier session stored. A webpack or Rspack start compiles a moved project once, ahead of the modules that its build serves from the same generation. A Farm pass qualifies its fallback storage once.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A shared cache is held through its lease until the build, watcher or compiler that uses it ends, and a Vite server or watching build resets its own there. Each of these ends closes the open bridge. Farm publishes no end, so its session lasts as long as its process.
 */
export function createTtscPluginOptions(
  rawOptions: TtscUnpluginOptions | undefined = {},
  meta: UnpluginContextMeta,
  /** What the plugin runs on; this process and its native watches if omitted. */
  system: {
    /** A cache of one plugin instance, or of all builds with its options. */
    createCache: () => TtscTransformCache;
    createServeInputs: () => ViteServeInputWatch;
    /** The directory a host without a configured root runs in. */
    cwd: () => string;
    /** Where the polling overrides of the hosts are read from. */
    environment: NodeJS.ProcessEnv;
    /** Qualifies the fallback record storage of a Farm root. */
    farmFallback: typeof farmRecordFallback;
    openBridge: typeof openHostWatchBridge;
    /** The session webpack and Rspack share compiles through, if any. */
    session?: string | undefined;
    /** Opens the store a watching session keeps its compiles in, if any. */
    store?: () => string | undefined;
  } = {
    createCache: createTtscTransformCache,
    createServeInputs: createViteServeInputWatch,
    cwd: process.cwd,
    environment: process.env,
    farmFallback: farmRecordFallback,
    openBridge: openHostWatchBridge,
    session: INHERITED_SESSION,
    store: () => userStateDirectory(SHARED_COMPILE_STORE),
  },
): UnpluginOptions {
  const options = resolveOptions(rawOptions);
  if (meta.framework === "esbuild")
    return createEsbuildOptions(options, isTransformTarget);
  // webpack and Rspack call this factory once per compiler, so the client,
  // server, and edge compilers of one Next build each compiled the same
  // program. Equal options share one process-wide cache, whose lease spans
  // all of their sessions (samchon/ttsc#1396).
  const openShared = () =>
    sharedBuildTransformCache(JSON.stringify(options), system.createCache);
  const shared =
    meta.framework === "webpack" || meta.framework === "rspack"
      ? openShared()
      : undefined;
  shared?.lease.acquire();
  // Next's webpack build worker runs each compiler in a process of its own,
  // and each compiled the same program again (samchon/ttsc#2552).
  if (shared !== undefined)
    shareTtscTransformCache(shared.cache, system.session);
  // A Rollup config array builds one program once per entry, each with an
  // instance of its own or one that ends its session between them
  // (samchon/ttsc#2568).
  const rollup =
    meta.framework === "rollup" || meta.framework === "rolldown"
      ? openShared()
      : undefined;
  const rollupSessions =
    rollup === undefined ? undefined : createBuildSessionLease(rollup.lease);
  // A non-watching Vite build keeps its generation from one environment's
  // build to the next, and to a build of another instance with equal options,
  // instead of compiling the program again for each. A server and a watching
  // build reset the cache of their own at their own boundaries.
  const viteLifecycle = createViteBuildLifecycle(
    shared?.cache ?? rollup?.cache ?? system.createCache(),
    meta.framework === "vite" ? openShared : undefined,
  );
  const transformCache = (): TtscTransformCache => viteLifecycle.cache;
  const serveInputs = system.createServeInputs();
  let aliases: unknown;
  // A watching session started again serves what the last one compiled
  // (samchon/ttsc#2666). The store is opened once, by the first delivery that
  // watches.
  let store: { directory: string | undefined } | undefined;
  const watchingStore = (watching: boolean | undefined): { store?: string } => {
    if (watching !== true) return {};
    const { directory } = (store ??= { directory: system.store?.() });
    return directory === undefined ? {} : { store: directory };
  };
  // The observer a watching build gets for the compiler predicates its own
  // channel cannot observe, opened by the session's first watching delivery
  // and closed where the session ends (samchon/ttsc#1388).
  let bridge: HostWatchBridge | undefined;
  let recordArgumentsIdentity: string | undefined;
  // The bridge's change sequence when the current pass opened. A pass proves
  // the generation once, at its first delivery, and serves every later module
  // of the pass from it, so a delivery may carry a state a change since the
  // pass opened has left, however late its own transform began. Registration
  // proves each input against changes since this token, not since the
  // transform, which would have answered the bridge's signal with the stale
  // delivery itself (samchon/ttsc#1460).
  let passStartedAt: number | undefined;
  // Farm reports no watch mode to a transform. Its development mode is the one
  // that watches: `farm start` and `farm watch` resolve it, `farm build` does
  // not.
  let farmWatching: boolean | undefined;
  // Farm's configured root, which Farm relates every watch file to. Its
  // records live below it like every host's, and Farm is told of each move,
  // since its watcher ignores `node_modules` (samchon/ttsc#1942).
  let farmRoot: string | undefined;
  const farmUpdates = createFarmRecordUpdates();
  const hostRoot = (): string => selectBuildHostRoot(farmRoot, system.cwd);
  // Where a host that cannot write below its root keeps its records
  // (samchon/ttsc#1480): below this user's temporary directory, which every
  // host this factory serves accepts but Farm on another drive, which Farm 1
  // cannot relate to its root. Farm's answer reads the storage itself, so one
  // pass asks once (samchon/ttsc#2444), and each write checks it again.
  let farmFallback: { directory: string | undefined } | undefined;
  const recordFallback = (): string | undefined =>
    farmRoot === undefined
      ? fallbackToolDirectoryLocation(hostRoot())
      : (farmFallback ??= { directory: system.farmFallback(farmRoot) })
          .directory;
  // The session's bridge: a Farm one tells Farm of each record it moves.
  const openBridge = (
    context: Parameters<typeof buildHostDeclaresPolling>[0],
  ): HostWatchBridge =>
    system.openBridge(
      hostRoot(),
      {},
      buildHostDeclaresPolling(
        context,
        system.environment,
        viteLifecycle.usePolling,
      ),
      farmRoot === undefined ? undefined : farmUpdates.request,
      {
        // Rollup, Rolldown and a Vite build visit every module in each build,
        // so one signal for all of them starts it, and Rollup asks which of
        // them must run. The others run only what depends on a moved file.
        modules:
          meta.framework === "webpack" ||
          meta.framework === "rspack" ||
          meta.framework === "farm",
        // Farm reports no end of an update.
        passes: meta.framework !== "farm",
      },
    );
  const closeBridge = async (): Promise<void> => {
    const open = bridge;
    bridge = undefined;
    passStartedAt = undefined;
    await open?.close();
  };
  // Whether the host watches: it then observes the compiler's inputs through
  // the session's bridge, whose sequence token is taken before the compile,
  // as the dev server's is. Every other host is one-shot and proves the
  // record at its next start. Read from the context unplugin hands every hook,
  // `buildStart` and `transform` alike.
  const hostWatching = (context: {
    getNativeBuildContext?: () => NativeBuildContext | undefined;
    meta?: { watchMode?: boolean };
  }): boolean => {
    if (viteLifecycle.command === "serve") return false;
    const native = context.getNativeBuildContext?.();
    return native?.framework === "webpack" || native?.framework === "rspack"
      ? (native.compiler as { watchMode?: boolean }).watchMode === true
      : native?.framework === "farm"
        ? farmWatching === true
        : native === undefined && context.meta?.watchMode === true;
  };
  // Whether the adapter transforms a module id. A host-generated wrapper such
  // as `?raw` is not the file's program (samchon/ttsc#1394).
  const includes = (id: string): boolean =>
    isTransformTarget(stripQuery(id)) && !isHostWrapperQuery(id);
  // Whether the host restores modules from a cache of its own that the adapter
  // cannot answer module by module, so that a build start must prove every
  // record of the tool directory, and a watching session's bridge take each,
  // for the modules no delivery of this process produced (samchon/ttsc#1481).
  // webpack, Rspack, and Farm keep such caches, and none says which projects
  // it holds; webpack 5's and Rspack 2's key a module by neither the tsconfig
  // nor any option the adapter compiled it under, measured, so an instance's
  // own project is no bound either. Rollup, and a Vite build on Rollup, ask
  // before they serve each module from theirs, and the adapter proves the
  // record of the module then (`createRollupCachedModuleProof`); Rolldown and
  // a Vite build on it keep none, nor does a dev server across a restart. A
  // host this cannot tell apart proves every record.
  const restoresUnanswered = (context: {
    getNativeBuildContext?: () => NativeBuildContext | undefined;
    meta?: { rollupVersion?: string };
  }): boolean =>
    viteLifecycle.command !== "serve" &&
    (context.getNativeBuildContext?.() !== undefined ||
      context.meta?.rollupVersion === undefined);
  // Opens a pass before the host validates a module against its persistent
  // cache: a project whose state moved while nothing ran is heard through its
  // record, which only a proof here can move. A watching host's bridge opens
  // for its first pass and takes every record, so a project the host restores
  // whole from its cache, with no delivery in this process, is observed from
  // then on. A later pass of that session has the bridge observing already,
  // and only changed compiler arguments require a new inventory. A one-shot
  // host proves the records at each start. A host whose cache the adapter
  // answers module by module, or that keeps none, has nothing for either to
  // cover.
  // `proven` names records the same start has just found unchanged.
  const openPass = (
    context: Parameters<typeof hostWatching>[0] &
      Parameters<typeof restoresUnanswered>[0],
    proven?: ReadonlySet<string>,
  ): void => {
    const opening = bridge === undefined;
    if (opening && hostWatching(context))
      bridge = openBridge(context.getNativeBuildContext?.());
    passStartedAt = bridge?.begin();
    if (!restoresUnanswered(context)) return;
    const identity = captureCompilerArguments(
      resolveCompilerEnvironment(options.runExternalCode),
    ).identity;
    if (!opening && recordArgumentsIdentity === identity) return;
    recordArgumentsIdentity = undefined;
    // Below the root, and in the fallback a host that cannot write there
    // keeps its records in (samchon/ttsc#1480).
    const refresh = (): void => {
      refreshProjectRecordFiles(
        hostToolDirectory(hostRoot()),
        bridge,
        undefined,
        identity,
        false,
        proven,
      );
      const fallback = recordFallback();
      if (fallback !== undefined)
        refreshProjectRecordFiles(fallback, bridge, undefined, identity, true);
    };
    const native = context.getNativeBuildContext?.();
    if (native?.framework === "webpack" || native?.framework === "rspack")
      projectSignals.beforeBuild(startOfBuild(native.compiler), refresh);
    else refresh();
    recordArgumentsIdentity = identity;
  };
  // Whether a compiler hook opened the pass that `buildStart` belongs to.
  let passOpened = false;
  // The options a delivery to Rollup is compiled under, read again once the
  // aliases Vite resolves or the effective compiler argument transport change.
  let deliveryOptions:
    | { aliases: unknown; environment: string; identity: string }
    | undefined;
  const currentDeliveryOptions = (): string => {
    const compilerEnvironment = resolveCompilerEnvironment(
      options.runExternalCode,
    );
    const environment = compilerEnvironmentIdentity(compilerEnvironment);
    if (
      deliveryOptions === undefined ||
      deliveryOptions.aliases !== aliases ||
      deliveryOptions.environment !== environment
    )
      deliveryOptions = {
        aliases,
        environment,
        identity: rollupDeliveryOptions(
          options,
          createAliasPaths(aliases),
          compilerEnvironment,
        ),
      };
    return deliveryOptions.identity;
  };
  // Rollup's cache, which Rollup, and a Vite build on Rollup, serve a module
  // from after asking `shouldTransformCachedModule`; Rolldown takes neither.
  // A build without a watching session's bridge proves the record of each
  // project whose module Rollup is about to restore.
  const cachedModules = createRollupCachedModuleProof(
    name,
    includes,
    currentDeliveryOptions,
    () => bridge,
    stripQuery,
  );
  const answersRollupCache = (context: {
    getNativeBuildContext?: () => NativeBuildContext | undefined;
    meta?: { rolldownVersion?: string; rollupVersion?: string };
  }): boolean =>
    viteLifecycle.command !== "serve" &&
    context.getNativeBuildContext?.() === undefined &&
    context.meta?.rollupVersion !== undefined &&
    context.meta.rolldownVersion === undefined;
  // A module Rollup would serve from its cache runs again once a change reached
  // it (samchon/ttsc#1460), and in a build without a watching session wherever
  // its delivery's record moved since (`createRollupCachedModuleProof`).
  const shouldTransformCachedModule = (module: {
    id: string;
    meta?: Record<string, unknown>;
  }): true | null => (cachedModules.moved(module) ? true : null);

  // The project signals a Rollup, Rolldown or Vite build watches, and the
  // plugin context of the build in progress. A file watched through a
  // transform's context belongs to that module, and Rollup drops the cached
  // output of every module such a file belongs to. Watched through the plugin's
  // context, it starts a build and leaves the question of each module to
  // `shouldTransformCachedModule`. Rollup forgets it with each build.
  const projectSignalFiles = new Set<string>();
  let buildContext: { addWatchFile(file: string): void } | undefined;
  const hearHostChange = (id: string): void => bridge?.changed(stripQuery(id));
  const endBuild = (error: unknown): void =>
    bridge?.compiled(undefined, error === undefined);

  const endRollupBuild = function (
    this: { meta?: { watchMode?: boolean } },
    error?: unknown,
  ): void {
    endBuild(error);
    if (this.meta?.watchMode !== true) rollupSessions?.end();
  };
  const closeBuildWatcher = async (): Promise<void> => {
    rollupSessions?.close();
    await closeBridge();
  };
  // The projects this instance delivered a module of. A host without a
  // persistent cache holds no module for the next start to spare.
  const deliveredProjects = new Set<string>();
  // Shared compiler hook wiring for webpack and Rspack so both hosts stay
  // identical across source-map restoration, dependency reporting, watch
  // closure and shared-cache lease release.
  const wireCompilerHooks = (compiler: {
    options: PersistentCompilerOptions & { module: { rules: unknown[] } };
    watching?: { watchOptions?: { ignored?: unknown } };
    hooks: {
      run?: {
        tapPromise(name: string, callback: () => Promise<void>): void;
      };
      watchRun?: {
        tapPromise(name: string, callback: () => Promise<void>): void;
      };
      done: {
        tap(
          name: string,
          callback: (stats: {
            compilation: { fileDependencies: Iterable<string> };
          }) => void,
        ): void;
      };
      invalid?: {
        tap(name: string, callback: (file: string | null) => void): void;
      };
      watchClose: { tap(name: string, callback: () => void): void };
      shutdown: { tap(name: string, callback: () => void): void };
    };
  }): void => {
    registerTtscSourceMapLoader(compiler);
    // unplugin calls `buildStart` in `make`, which is too late for Rspack to
    // hear of a changed record: it has validated its persistent cache by then
    // (samchon/ttsc#2811).
    const native = {
      compiler,
      framework: meta.framework,
    } as unknown as NativeBuildContext;
    const context = { getNativeBuildContext: () => native };
    const host = persistentCompilerName(meta.framework, compiler.options);
    const recordDirectory = (): string =>
      path.join(hostToolDirectory(hostRoot()), PROJECT_RECORD_DIRECTORY);
    // Compiled first, a moved project tells only the modules its change
    // reaches. An open bridge has told them already.
    const compileMoved = (): Promise<ReadonlySet<string>> => {
      beginTtscTransformBuild(transformCache());
      const watching = hostWatching(context);
      const fallback = recordFallback();
      const buildStart = startOfBuild(compiler);
      return compileMovedProjects({
        compilerArgumentsIdentity: captureCompilerArguments(
          resolveCompilerEnvironment(options.runExternalCode),
        ).identity,
        deliver: async (module) =>
          transformTtsc(
            module,
            fs.readFileSync(module, "utf8"),
            options,
            aliases,
            transformCache(),
            {
              exactPath: true,
              markVolatile: () => undefined,
              project: {
                buildStart,
                register: () => undefined,
                toolDirectory: hostToolDirectory(hostRoot()),
                ...(fallback === undefined
                  ? {}
                  : {
                      [MANAGED_PROJECT_RECORDS]:
                        "fallbackToolDirectory" as const,
                      fallbackToolDirectory: fallback,
                    }),
              },
              watching,
              ...watchingStore(watching),
            },
          ),
        records: hostProjects.read(recordDirectory(), host!),
      });
    };
    const open = async (): Promise<void> => {
      openPass(
        context,
        host === undefined || bridge !== undefined
          ? undefined
          : await compileMoved(),
      );
      passOpened = true;
    };
    compiler.hooks.run?.tapPromise(name, open);
    compiler.hooks.watchRun?.tapPromise(name, async () => {
      const fallback = recordFallback();
      watchProjectRecords(
        compiler.watching,
        [
          hostToolDirectory(hostRoot()),
          ...(fallback === undefined ? [] : [fallback]),
        ].map((directory) => path.join(directory, PROJECT_RECORD_DIRECTORY)),
      );
      await open();
    });
    // Called at the first event of a change, before the build that the host
    // delays by its aggregation time. The signals of the modules the change
    // reaches then move in time for that build.
    compiler.hooks.invalid?.tap(name, (file) => {
      if (typeof file === "string") hearHostChange(file);
    });
    // Noted once a session, and again when a build delivered a new project.
    let noted: number | undefined;
    compiler.hooks.done.tap(name, (stats) => {
      const { fileDependencies } = stats.compilation;
      reportCompiledProjectRecords(bridge, fileDependencies);
      if (host === undefined || noted === deliveredProjects.size) return;
      noted = deliveredProjects.size;
      const files = new Set(fileDependencies);
      hostProjects.note(recordDirectory(), host, (file) => files.has(file));
    });
    compiler.hooks.watchClose.tap(name, () => {
      // A compiler can watch again with different session options.
      closeBridge().catch(() => undefined);
    });
    compiler.hooks.shutdown.tap(name, () => {
      // The shared generation outlives this compiler for the next one; the
      // lease resets it once no compiler has used it for its grace.
      shared?.lease.release();
      closeBridge().catch(() => undefined);
    });
  };

  return {
    name,
    enforce: "pre",

    vite: {
      configResolved(config) {
        // Vite resolves a root-relative replacement such as `"/src"` against
        // its root before the filesystem, so each alias carries the root it
        // belongs to (samchon/ttsc#1399).
        aliases = Array.isArray(config.resolve.alias)
          ? config.resolve.alias.map((alias) => ({
              ...alias,
              root: config.root,
            }))
          : config.resolve.alias;
        // Re-read per config resolution: a plugin instance reused across a
        // serve and a later build must stop routing missing inputs to the
        // serve-time poll, even though the closed server stays attached
        // (see the dispose note in vite/createViteServeInputWatch.ts).
        // `server.watch: null` disables Vite's watcher outright, which is how
        // a one-shot consumer (a `vitest --run` suite above all) configures the
        // dev server. Nothing can then deliver a change event, so every watch
        // registration is dead weight, and not cheap dead weight: Vite's
        // import analysis resolves each registered path like a real import of
        // the transformed module, once per module, which is the dominant cost
        // of a delivered module in a project with a real dependency graph
        // (samchon/ttsc#1246).
        // Read on the same principle as the line above, from the half of the
        // config that governs a build rather than a server. The comparison is
        // loose where the server's is strict because the two defaults differ:
        // `server.watch` is an object unless explicitly `null`, while
        // `build.watch` is absent or `null` unless `--watch` supplies one.
        viteLifecycle.configure(config);
        // A host told to poll has said native notifications do not work on
        // its filesystem, so no generation may take a watcher's silence as
        // proof there (samchon/ttsc#1395). Vite's chokidar reads the same
        // environment override `hostDeclaresPolling` does.
        declareTtscTransformPolling(
          transformCache(),
          hostDeclaresPolling(system.environment, viteLifecycle.usePolling),
        );
        const usesRolldown =
          (this?.meta as { rolldownVersion?: string } | undefined)
            ?.rolldownVersion !== undefined;
        if (!usesRolldown) includeViteRollupProjectRecords(config);
        installViteDependencyScanPlugins(
          config,
          isTransformTarget,
          (source, file) => {
            const startedAt = viteLifecycle.watching
              ? serveInputs.begin()
              : undefined;
            return transformTtsc(
              file,
              source,
              options,
              aliases,
              transformCache(),
              {
                exactPath: true,
                watching: viteLifecycle.watching,
                ...watchingStore(viteLifecycle.watching),
                ...createViteServeWatchHooks(
                  "serve",
                  viteLifecycle.watching,
                  serveInputs,
                  file,
                  startedAt,
                ),
              },
            );
          },
          usesRolldown ? "rolldown" : "esbuild",
        );
      },
      // Compiler dependencies belong to the filesystem watch graph. Vite's
      // transform-context addWatchFile also inserts runtime imports, so none
      // of those dependencies may use that channel during serve (#1368).
      configureServer(server) {
        serveInputs.attach(server);
      },
      watchChange(id, change) {
        hearHostChange(id);
        if (change.event === "delete") serveInputs.forget(stripQuery(id));
      },
      // Vite calls buildEnd when the dev server closes, and Rollup calls it at
      // the end of every build phase; drop every poller and, once the last
      // overlapping container has closed, every generation-owned filesystem
      // tracker as well.
      //
      // Disposing here is right wherever the end of a build phase is also the
      // end of the session: a dev server, and an ordinary one-shot build. It is
      // wrong for a watching build, whose watcher repeats build phases, so it
      // means "this pass ended" there — measured as
      // `buildStart -> buildEnd -> ... -> buildStart -> buildEnd` across
      // `vite build --watch` rebuilds. Disposing on that repeat discarded the
      // generation once per rebuild independently of the `buildStart` clear, so
      // fixing one of the two sites alone left this host recompiling the whole
      // project per edit (samchon/ttsc#1301). The watching build hands its
      // teardown to `closeWatcher` below instead.
      async buildEnd(error) {
        endBuild(error);
        if (viteLifecycle.end(this)) {
          await serveInputs.dispose();
        }
      },
      // The watching build's real teardown, and the only hook in a
      // `vite build --watch` trace that fires exactly once: buildEnd,
      // writeBundle and closeBundle all repeat per rebuild there. A generation
      // retained across passes owns directory watchers, so this is where they
      // are released. Vite's dev server drives no Rollup watcher and an
      // ordinary build closes its bundle instead, so neither reaches here;
      // a host that fired both would simply reset twice, which is idempotent.
      //
      // The container bookkeeping is cleared with the cache, and the owner set
      // is replaced rather than merely zeroed alongside it. A watcher closed
      // mid-rebuild leaves a container still registered, and its later
      // `buildEnd` would then decrement a counter that is already zero and
      // strand it below zero, after which the disposal above could never fire
      // again for this plugin instance.
      async closeWatcher() {
        viteLifecycle.close();
        await serveInputs.dispose();
        await closeBridge();
      },
      // A `vite build` bundles through Rollup, whose cache the Rollup block
      // below answers; Rolldown, behind Vite 8, takes no such hook and ignores
      // it.
      shouldTransformCachedModule,
    },

    // Rollup and Rolldown carry none of the Vite block's hooks, so before this
    // they had no disposal site at all. They get both halves of the same
    // boundary: a watching session ends at `closeWatcher`, and a one-shot build
    // ends when its build phase does. `this.meta.watchMode` separates the two
    // there, the way `build.watch` does for Vite, so a one-shot build is not
    // left without a site the way `vite build` was (samchon/ttsc#1301).
    // unplugin merges each of these blocks only into its own adapter, so the
    // Vite adapter never receives them.
    //
    // A `buildEnd` at the top level instead of inside a block would be a
    // regression rather than a shorthand: unplugin forwards a top-level one to
    // esbuild's `onEnd` and to webpack's and Rspack's `hooks.emit`, each of
    // which repeats per rebuild, so those hosts would start discarding a valid
    // generation on every edit, which is samchon/ttsc#1300 again.
    rollup: {
      buildEnd: endRollupBuild,
      closeWatcher: closeBuildWatcher,
      // Rollup asks here before it serves a module from its cache. A file
      // moved while Rollup is building invalidates the cache that build
      // started from, and the build's own result then replaces it, so the
      // modules were served from the cache on the rerun and stayed on their
      // old output (samchon/ttsc#1460). The bridge knows the state each output
      // was delivered under instead, and answers for each module. A build
      // handed a cache has no watcher at all, and its modules run again
      // wherever their delivery's record moved since, which that build proves
      // first.
      shouldTransformCachedModule,
      watchChange: hearHostChange,
    },
    rolldown: {
      buildEnd: endRollupBuild,
      closeWatcher: closeBuildWatcher,
      watchChange: hearHostChange,
    },

    // These hosts map a top-level buildEnd to a per-compilation hook, so use
    // their true compiler or context teardown instead. The custom callbacks
    // are installed by unplugin alongside its ordinary transform wiring.
    webpack: wireCompilerHooks,
    rspack: wireCompilerHooks,
    farm: {
      // Farm offers no per-module opt-out of its persistent cache, so where
      // no record can be written its cache is turned off (samchon/ttsc#1480).
      config: (config: {
        compilation?: { persistentCache?: unknown };
        root?: string;
      }) => farmPersistentCacheWithoutRecords(config, system.cwd()),
      configResolved(config: {
        compilation?: { mode?: string; watch?: unknown };
        root?: string;
      }) {
        farmWatching =
          config.compilation?.mode === "development" ||
          (config.compilation?.watch ?? false) !== false;
        farmRoot = resolveConfiguredHostRoot(config.root ?? ".");
      },
      // Farm calls buildStart only for the initial compilation. Every update
      // opens a new pass so a failed verdict can recover, while an unchanged
      // successful generation remains reusable across its module deliveries.
      updateModules: {
        executor() {
          farmFallback = undefined;
          beginTtscTransformBuild(transformCache());
          passStartedAt = bridge?.begin();
        },
      },
      // The compiler and dev server the record moves are reported to
      // (`createFarmRecordUpdates`). Farm 1's `configureDevServer`, which
      // Farm 2's plugin schema refuses, joins once a Farm 1 compiler arrives.
      ...farmUpdates.hooks,
    },
    buildStart() {
      farmFallback = undefined;
      cachedModules.begin();
      viteLifecycle.start(this);
      rollupSessions?.begin(hostWatching(this));
      if (viteLifecycle.command !== undefined) {
        declareTtscTransformPolling(
          transformCache(),
          hostDeclaresPolling(system.environment, viteLifecycle.usePolling),
        );
      }
      // Persistent validation exists for a session that spans edits it can
      // observe, and a dev server told to open no watcher is not one:
      // `server.watch: null` leaves Vite with no change channel at all, so no
      // edit can reach the session, nothing invalidates what one touched, and
      // no client is hot-updated. Validating each delivery there does not buy
      // freshness, it buys incoherence — modules delivered before an edit and
      // after it would come from two different compilations of one program —
      // while costing a full derived-input proof per delivered module. The pass
      // lifecycle settles each module's first delivery against the generation
      // the session started from, exactly as a build does, and still
      // revalidates a module this session already delivered. A one-shot suite
      // configures precisely this server (`vitest --run` sets `server.watch =
      // null`) and is the workload behind samchon/ttsc#970
      // (samchon/ttsc#1260). The neighbouring watch-registration decision reads
      // the same two properties for the same reason.
      //
      // Opening a pass no longer discards the generation, so the `else` branch
      // is what every host with a repeating `buildStart` takes without paying a
      // whole-project transform per rebuild (samchon/ttsc#1300).
      if (viteLifecycle.command === "serve" && viteLifecycle.watching) {
        resetTtscTransformCache(transformCache());
      } else {
        beginTtscTransformBuild(transformCache());
        if (!passOpened) openPass(this);
        passOpened = false;
        if (this.getNativeBuildContext?.() === undefined) {
          buildContext = this;
          for (const file of projectSignalFiles) this.addWatchFile(file);
        }
      }
    },

    transformInclude: includes,

    async transform(source, id) {
      const file = stripQuery(id);
      if (!includes(id)) {
        return undefined;
      }
      // The project-root observer is already live when a Vite serve transform
      // begins. Its sequence token lets registration prove only inputs that
      // could have changed during compilation, instead of synchronously
      // re-reading every input in a large compiler graph.
      const serveStartedAt =
        viteLifecycle.command === "serve" && viteLifecycle.watching
          ? serveInputs.begin()
          : undefined;
      const native = this.getNativeBuildContext?.();
      // The bridge opened with the first pass (`buildStart`); a host that
      // opened none before its first transform gets it here.
      const bridgeStartedAt = hostWatching(this)
        ? (passStartedAt ??= (bridge ??= openBridge(
            this.getNativeBuildContext?.(),
          )).begin())
        : undefined;
      // A build host takes the module's and the project's signal, and nothing
      // else, through the same channel that watches the module itself: Farm
      // relates a watch file to the module that named it, and the webpack and
      // Rspack loader contexts hold the module-level channel (a
      // compilation-level one schedules a pass without invalidating the
      // module). Every other host takes the project's signal alone, for its
      // build instead of the module.
      const { addWatchFile, loaderContext } = createBuildWatchFile(
        this,
        native,
        file,
      );
      const watchForBuild = (signal: string): void => {
        projectSignalFiles.add(signal);
        try {
          (buildContext ?? this).addWatchFile(signal);
        } catch {
          // Another build of this instance has ended since it began.
          addWatchFile(signal);
        }
      };
      const toolDirectory = hostToolDirectory(hostRoot());
      const viteServeHooks = createViteServeWatchHooks(
        viteLifecycle.command,
        viteLifecycle.watching,
        serveInputs,
        file,
        serveStartedAt,
      );
      const fallback =
        viteServeHooks === undefined ? recordFallback() : undefined;
      // Lifecycle admission needs an actual host declaration, rather than the
      // ordinary bridge helper's default when no watch capability is reported.
      const watching =
        viteLifecycle.command === "serve"
          ? viteLifecycle.watching
          : viteLifecycle.command === "build"
            ? viteLifecycle.buildWatching
            : native?.framework === "webpack" || native?.framework === "rspack"
              ? (native.compiler as { watchMode?: boolean }).watchMode
              : native?.framework === "farm"
                ? farmWatching
                : (this as { meta?: { watchMode?: boolean } }).meta?.watchMode;
      // What the delivery was handed, for Rollup's cache to be answered by:
      // the record, or that no cache may serve the module.
      const handed: {
        record?: NonNullable<NonNullable<TtscRollupDelivery>["record"]>;
        unprovable: boolean;
      } = { unprovable: false };
      const result = await transformTtsc(
        file,
        source,
        options,
        aliases,
        transformCache(),
        {
          watching,
          ...watchingStore(watching),
          // A dev server keys each importer on its own inputs through its
          // module graph; a watcherless one has no invalidation channel and
          // needs no derivation.
          ...(viteServeHooks ?? {
            project: {
              register: (registration: TtscProjectRegistration) => {
                deliveredProjects.add(registration.record);
                const state = registerProjectRecord({
                  addWatchFile,
                  module:
                    native === undefined
                      ? { file, watchProject: watchForBuild }
                      : {
                          file,
                          watchModule: addWatchFile,
                          watchProject: addWatchFile,
                        },
                  ...(bridge !== undefined && bridgeStartedAt !== undefined
                    ? {
                        bridge: {
                          instance: bridge,
                          startedAt: bridgeStartedAt,
                        },
                      }
                    : {}),
                  registration,
                });
                if (registration.digest === undefined) handed.unprovable = true;
                else
                  handed.record = {
                    digest: registration.digest,
                    file: registration.record,
                    ...(registration[MANAGED_PROJECT_RECORDS] === true
                      ? { privateStorage: true as const }
                      : {}),
                    ...(state === undefined ? {} : { state }),
                  };
              },
              toolDirectory,
              ...(fallback === undefined
                ? {}
                : {
                    [MANAGED_PROJECT_RECORDS]: "fallbackToolDirectory" as const,
                    fallbackToolDirectory: fallback,
                  }),
              signalsModules: bridge !== undefined && native !== undefined,
              watching: bridge !== undefined,
            },
          }),
          // A module the plugin declared volatile depends on non-file inputs,
          // which no file-dependency snapshot can represent; mark it
          // uncacheable where the bundler exposes that control.
          ...(answersRollupCache(this) || loaderContext?.cacheable !== undefined
            ? {
                markVolatile: () => {
                  handed.unprovable = true;
                  loaderContext?.cacheable?.(false);
                },
              }
            : {}),
        },
      );
      // Unplugin's webpack and Rspack loaders drop the map of a module that
      // arrived without one, which the first loader's module always does, so
      // the loader after it hands the map on (samchon/ttsc#1392).
      if (
        result?.map !== undefined &&
        (native?.framework === "webpack" || native?.framework === "rspack") &&
        native.loaderContext !== undefined
      ) {
        TTSC_SOURCE_MAP_STASH.set(native.loaderContext, result);
      }
      if (!answersRollupCache(this)) return result;
      // The module carries its delivery into Rollup's cache, a module passed
      // through untransformed too: its project's record still decides whether
      // a later generation takes it in. Unchanged code with a `null` map is
      // how a Rollup plugin leaves a module's code and mappings as they are.
      const delivered: {
        code: string;
        map?: TtscTransformResult["map"] | null;
        meta: Record<string, TtscRollupDelivery>;
      } = {
        ...(result ?? { code: source, map: null }),
        meta: cachedModules.deliver(
          handed.unprovable
            ? null
            : {
                options: currentDeliveryOptions(),
                ...(handed.record === undefined
                  ? {}
                  : { record: handed.record }),
              },
        ),
      };
      return delivered;
    },
  };
}

/** The options of webpack or Rspack that tell a persistent cache's owner. */
interface PersistentCompilerOptions {
  cache?: unknown;
  /** Rspack 1 keeps its persistent cache here. */
  experiments?: unknown;
  mode?: string;
  name?: string;
  output?: { path?: string };
}

/**
 * What tells a compiler with a persistent cache from others of its root, or
 * `undefined` when it keeps none (`hostProjects`).
 */
function persistentCompilerName(
  framework: string,
  options: PersistentCompilerOptions,
): string | undefined {
  const { cache: older } = (options.experiments ?? {}) as { cache?: unknown };
  const persists = [options.cache, older].some((cache) =>
    ["filesystem", "persistent"].includes(
      String((cache as { type?: unknown } | null | undefined)?.type),
    ),
  );
  return persists
    ? JSON.stringify([
        framework,
        options.name,
        options.mode,
        options.output?.path,
      ])
    : undefined;
}

/** When webpack or Rspack noted that its present build began. */
function startOfBuild(compiler: unknown): number {
  const { fsStartTime, watching } = compiler as {
    fsStartTime?: number;
    watching?: { startTime?: number };
  };
  return Math.min(
    Date.now(),
    fsStartTime ?? Infinity,
    watching?.startTime ?? Infinity,
  );
}
