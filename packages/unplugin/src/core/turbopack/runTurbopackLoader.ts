import { hostToolDirectory } from "../bridge/hostToolDirectory";
import { registerProjectRecord } from "../bridge/registerProjectRecord";
import { isTransformTarget } from "../isTransformTarget";
import type { ResolvedTtscUnpluginOptions } from "../options/ResolvedTtscUnpluginOptions";
import { resolveOptions } from "../options/resolveOptions";
import type { TtscTransformCache } from "../transform/cache/TtscTransformCache";
import { TtscCompileFailureError } from "../transform/errors/TtscCompileFailureError";
import { transformTtsc } from "../transform/transformTtsc";
import { captureCompilerArguments } from "../transform/tsconfig/captureCompilerArguments";
import { compilerEnvironmentIdentity } from "../transform/tsconfig/compilerEnvironmentIdentity";
import { resolveCompilerEnvironment } from "../transform/tsconfig/resolveCompilerEnvironment";
import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import type { TtscTransformHooks } from "../transform/watch/TtscTransformHooks";
import type { TtscTurbopackLoaderContext } from "./TtscTurbopackLoaderContext";
import { createTurbopackLoaderBindings } from "./createTurbopackLoaderBindings";
import type { createTurbopackWatchState } from "./createTurbopackWatchState";
import { failedModuleSource } from "./failedModuleSource";

/** Per-worker memo for argument digests and immutable/empty loader options. */
const WORKER_MEMO = new WeakMap<
  ReturnType<typeof createTurbopackWatchState>,
  {
    argsIdentity?: string;
    emptyOptions?: ResolvedTtscUnpluginOptions;
    envIdentity?: string;
    frozenOptions?: WeakMap<object, ResolvedTtscUnpluginOptions>;
  }
>();

function workerMemo(watchState: ReturnType<typeof createTurbopackWatchState>) {
  let memo = WORKER_MEMO.get(watchState);
  if (memo === undefined) {
    memo = {};
    WORKER_MEMO.set(watchState, memo);
  }
  return memo;
}

function isEmptyRecord(value: Record<string, unknown>): boolean {
  for (const key in value) {
    if (Object.hasOwn(value, key)) return false;
  }
  return true;
}

/**
 * Run one Turbopack loader delivery over the state its worker owns.
 *
 * The source returns unchanged for anything {@link isTransformTarget} excludes
 * and for a transform without a change. A development compile that ended in a
 * verdict is reported through `emitError`, and the module throws it. Every
 * other failure ends the loader run.
 *
 * @param context The loader context Turbopack supplies.
 * @param source The module's text.
 * @param worker What the worker keeps between deliveries, and its environment.
 * @evidence contracts/common.md#principled-implementation
 *   The shared inclusion predicate preserves non-program inputs. Async loader
 *   completion delivers changed code/map or original source; project records
 *   carry generation dependencies and only compile verdicts become failed modules
 *   in development, while infrastructure failures remain rejected loader runs.
 * @evidence contracts/common.md#clear-and-simple-design
 *   The loader owns callback adaptation and host hooks; compilation, records,
 *   option normalization and verdict encoding remain their dedicated boundaries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Bound host methods use the supported loader context. Keeping a worker for a
 *   reported compile verdict addresses Turbopack's real discard behavior without
 *   suppressing errors that cannot justify a reusable generation.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose explains input exclusions and failure distinctions; nearby
 *   paragraphs explain root records and the first delivery's proof.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   rootContext or native cwd anchors product-owned records within Turbopack's
 *   accepted filesystem root. The shared observer owns native case/path/watch
 *   capabilities; optional bound methods represent host loader capabilities.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Inclusion and shallow option/hook adaptation retain path/own-key text work.
 *   Shared transform validation pays current native identity, byte/list/graph
 *   proofs and compiler misses/map delivery; it is not one constant lookup.
 *   First inventory per tool root and changed invocation adds record parse/replay/IO, while watching
 *   registration adds qualified observer work and error modules serialize errors.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The worker's cache shares validated project generations across loader calls.
 *   Without a build-start boundary every hit qualifies current producer proofs
 *   before selecting output; native observer authority may avoid rereading
 *   proven unchanged populations.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The delivery borrows the worker's cache and bridges and retains nothing.
 */
export function runTurbopackLoader(
  context: TtscTurbopackLoaderContext,
  source: string,
  worker: {
    cache: TtscTransformCache;
    watchState: ReturnType<typeof createTurbopackWatchState>;
    environment: NodeJS.ProcessEnv;
    cwd: () => string;
  },
): void {
  const callback = context.async();
  // The loader context's `resourcePath` is the file's own; its query is
  // `resourceQuery`, so a `?` or `#` here belongs to a directory or file name.
  const file = context.resourcePath;
  // The shared predicate itself, not a copy of part of it. A rule wider than
  // the four exact TypeScript source rules is natural for a mixed project, but
  // it used to route JavaScript and virtual ids into the whole-project
  // transform that every other adapter excludes. The program has no entry for
  // them, so delivery fails (samchon/ttsc#1305).
  if (!isTransformTarget(file)) {
    callback(undefined, source);
    return;
  }
  // The project's signal and the module's own go into Turbopack's
  // `fileDependencies` set beside the module, and nothing else does: the bridge
  // moves the module's when an input that reaches it changes, so an edit to a
  // type-only input the compile consulted re-runs this loader
  // (`projectSignals`). `addDependency` is bound so the webpack loader
  // context stays `this` inside it; the hook fires on cache hits too, which is
  // required because the shared transform cache lives for the worker lifetime
  // across requests. A module the plugin declared volatile is marked
  // uncacheable through the same loader contract.
  //
  // The signals live in the tool directory of the root Turbopack resolved
  // (`rootContext`), inside its project filesystem root, which Turbopack
  // rejects a dependency outside of (samchon/ttsc#1422) and whose watcher
  // hears them move. Turbopack takes a dependency's state as its baseline only
  // when the loader returns, so a change landing before then never re-runs the
  // module (samchon/ttsc#1423); the bridge observes every input from the
  // compile on and moves the module's signal again until a registration, in
  // this worker or another, proves a delivery read the changed state.
  const bindings = createTurbopackLoaderBindings(context);
  const { addDependency, emitError } = bindings;
  const watching = worker.environment.NODE_ENV !== "production";
  const projectRoot = context.rootContext ?? worker.cwd();
  const toolDirectory = hostToolDirectory(projectRoot);
  const loaderOptions = bindings.readOptions();
  const memo = workerMemo(worker.watchState);
  const compilerEnv = resolveCompilerEnvironment(loaderOptions.runExternalCode);
  const envIdentity = compilerEnvironmentIdentity(compilerEnv);
  let compilerArguments: string;
  if (memo.envIdentity === envIdentity && memo.argsIdentity !== undefined) {
    compilerArguments = memo.argsIdentity;
  } else {
    compilerArguments = captureCompilerArguments(compilerEnv).identity;
    memo.envIdentity = envIdentity;
    memo.argsIdentity = compilerArguments;
  }
  let resolvedOptions: ResolvedTtscUnpluginOptions;
  if (isEmptyRecord(loaderOptions as Record<string, unknown>)) {
    resolvedOptions = memo.emptyOptions ??= resolveOptions(loaderOptions);
  } else if (Object.isFrozen(loaderOptions)) {
    const frozen = (memo.frozenOptions ??= new WeakMap());
    const cached = frozen.get(loaderOptions);
    if (cached !== undefined) {
      resolvedOptions = cached;
    } else {
      resolvedOptions = resolveOptions(loaderOptions);
      frozen.set(loaderOptions, resolvedOptions);
    }
  } else {
    resolvedOptions = resolveOptions(loaderOptions);
  }
  // Turbopack gives a loader no build start, so the records are proven at the
  // process's first delivery. A watching worker's bridge takes every record as
  // it opens, proving them as it does, and observes the projects the worker
  // restores from Turbopack's cache without a delivery from then on. A
  // one-shot worker proves the records of its own tool directory once, which
  // is the one `withTtsc` cannot prove for it: the wrapper knows only the
  // directory Next was started in, while a loader's records live below the
  // root Turbopack resolved, and a `turbopack.root` above the app, which is
  // how a monorepo is configured, makes those two different directories.
  const { bridge, startedAt: bridgeStartedAt } = worker.watchState.prepare({
    projectRoot,
    toolDirectory,
    compilerArguments,
    watching,
    canWatch: addDependency !== undefined,
  });
  const hooks: TtscTransformHooks = {
    exactPath: true,
    watching,
    ...(addDependency === undefined
      ? {}
      : {
          project: {
            register: (registration: TtscProjectRegistration) =>
              registerProjectRecord({
                addWatchFile: addDependency,
                ...(bridge !== undefined && bridgeStartedAt !== undefined
                  ? { bridge: { instance: bridge, startedAt: bridgeStartedAt } }
                  : {}),
                registration,
                module: {
                  file,
                  watchModule: addDependency,
                  watchProject: addDependency,
                },
              }),
            session: bridge ?? worker.watchState,
            signalsModules: bridge !== undefined,
            toolDirectory,
            // Turbopack takes no record outside its root, so a watching worker
            // refuses a module it could hand none (samchon/ttsc#1480).
            watching,
          },
        }),
    ...(bindings.markVolatile === undefined
      ? {}
      : { markVolatile: bindings.markVolatile }),
  };
  transformTtsc(
    file,
    source,
    resolvedOptions,
    undefined,
    worker.cache,
    hooks,
  ).then(
    (result) =>
      result === undefined
        ? callback(undefined, source)
        : callback(undefined, result.code, result.map),
    (error) => {
      // Turbopack discards a worker whose loader run failed and starts a fresh
      // one for the next, so in a development session a compile that failed
      // once cost every module of the project its own cold worker, and the
      // page's error outlasted the dev server's patience on a slow machine
      // (samchon/ttsc#1458). The compiler's verdict on the project's state, a
      // compile that ended in diagnostics or in an exception it reported, is
      // reported through the loader context's own channel instead, and the
      // module evaluates to that error, so the worker lives on and the page
      // retains the reported message under the adapter's generation validation.
      // A reported exception need not be deterministic for identical inputs.
      // Every other failure, an adapter error
      // before any compile or a generation the adapter could not capture
      // while its inputs kept changing, says nothing about the state, and a
      // module kept on it would never run again: the run fails, and Turbopack
      // runs the module again on its next request. A one-shot build, which
      // runs each module once, fails the run outright.
      if (
        !watching ||
        emitError === undefined ||
        !(error instanceof TtscCompileFailureError)
      ) {
        callback(error);
        return;
      }
      emitError(error);
      callback(undefined, failedModuleSource(error));
    },
  );
}
