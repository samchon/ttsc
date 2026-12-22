import { createTtscTransformCache } from "../transform/cache/createTtscTransformCache";
import { readTtscTransformSession } from "../transform/session/readTtscTransformSession";
import { shareTtscTransformCache } from "../transform/session/shareTtscTransformCache";
import type { TtscTurbopackLoaderContext } from "./TtscTurbopackLoaderContext";
import { createTurbopackWatchState } from "./createTurbopackWatchState";
import { runTurbopackLoader } from "./runTurbopackLoader";

/**
 * Per-process transform cache. Turbopack runs loaders in a worker pool and
 * never signals build boundaries to a loader, so the cache lives for the
 * worker's lifetime. Because no build-start boundary exists, every cache hit
 * validates current reuse premises before selecting output (see
 * `transformTtsc`). When `withTtsc` opened a session for the pool, the workers
 * can adopt equivalent proven publications rather than always compiling locally
 * (samchon/ttsc#1390).
 */
const transformCache = createTtscTransformCache();
shareTtscTransformCache(transformCache, readTtscTransformSession());

/**
 * Per-root watch bridges and per-tool-directory record refresh state for this
 * worker's lifetime. Keyed by root so multi-root monorepo workers isolate each
 * root's observer and persisted record refreshes.
 */
const watchState = createTurbopackWatchState();

/**
 * Standalone webpack-loader entrypoint for Turbopack.
 *
 * Turbopack cannot load unplugin-based plugins (no JS plugin API), but its
 * `turbopack.rules` accept webpack loaders, and a ttsc transform is exactly
 * loader-shaped: pure TypeScript source in, transformed source out. Wire it per
 * extension:
 *
 * ```js
 * // next.config.mjs
 * const nextConfig = {
 *   turbopack: {
 *     rules: {
 *       "*.ts": { loaders: ["@ttsc/unplugin/turbopack"] },
 *       "*.tsx": { loaders: ["@ttsc/unplugin/turbopack"] },
 *       "*.mts": { loaders: ["@ttsc/unplugin/turbopack"] },
 *       "*.cts": { loaders: ["@ttsc/unplugin/turbopack"] },
 *     },
 *   },
 * };
 * ```
 *
 * Pass `TtscUnpluginOptions` through the rule's `options` object. The loader
 * returns the source unchanged for anything the shared source predicate
 * excludes: declaration files, `node_modules` paths, non-TypeScript sources,
 * and virtual ids. It also preserves transforms that produce no change, because
 * a broad rule glob routes everything matching the extension through the
 * loader.
 *
 * @evidence contracts/common.md#principled-implementation The entry owns what one worker process keeps, and hands it with each delivery to the loader that adapts Turbopack's context.
 * @evidence contracts/common.md#clear-and-simple-design The public signature is the webpack loader's alone; the worker's state stays an internal parameter of the delegate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts It adds no behavior beside the delegate, so a supplied worker and the real one run the same loader.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains loader wiring, input exclusions and why both states live as long as the worker.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It forwards the host's context and performs no path or filesystem operation of its own.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One delegation chooses no processing strategy.
 * @evidence contracts/performance.md#reuse-equivalent-work One worker cache serves every loader call, and an inherited session shares compiles across the pool's workers.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The worker owns its cache, per-root watch bridges and refreshed-root identity
 *   maps for its lifetime.
 *   Turbopack exposes no loader teardown hook, so native live resources rely on
 *   worker lifetime rather than this function's explicit join/close. Persistent
 *   session storage has its own pruning owner; no count/byte cap or descendant
 *   cleanup guarantee follows from the worker exit. Refreshed roots record an
 *   attempted inventory even when inaccessible, not a completed proof certificate.
 */
export function turbopack(
  this: TtscTurbopackLoaderContext,
  source: string,
): void {
  runTurbopackLoader(this, source, {
    cache: transformCache,
    watchState,
    environment: process.env,
    cwd: () => process.cwd(),
  });
}
