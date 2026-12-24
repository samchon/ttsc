import { createTtscTransformCache } from "../transform/cache/createTtscTransformCache";
import { sharedBuildTransformCache } from "../transform/cache/sharedBuildTransformCache";
import type { BunLikePlugin } from "./BunLikePlugin";
import type { TtscBunOptions } from "./TtscBunOptions";
import { createBunPlugin } from "./createBunPlugin";

/**
 * Create a ttsc plugin for Bun's bundler AND runtime.
 *
 * Bun does not implement the unplugin protocol, so this adapter wires the
 * shared ttsc transform core to Bun's `onLoad` hook directly. It reads each
 * included file from disk and forwards the content to the transform. Under
 * `Bun.build`, excluded files and no-op transforms return `undefined` so the
 * next loader retains ownership. Entries supplied through `BuildConfig.files`
 * also stay with Bun's in-memory loader: they are not filesystem project inputs
 * and reading the same path from disk would either fail or silently replace the
 * configured contents. The runtime `Bun.plugin()` API rejects an undefined
 * `onLoad` result, so that path explicitly returns the original source and
 * loader instead.
 *
 * The same object works for `Bun.build({ plugins: [ttsc()] })` (bundler) and
 * for `Bun.plugin(ttsc())` / a `bunfig.toml` preload (runtime) — see
 * `bun-register`. Every result carries an explicit `loader` so Bun keeps
 * transpiling the emitted TypeScript at runtime;
 * `bunTypeScriptTransformSourcePattern` only matches TypeScript, so the loader
 * is always `ts`/`tsx`. A runtime plugin instance is one immutable load
 * session, like Bun's own module cache; restart the process after changing
 * compiler inputs.
 *
 * The `filter` option narrows the project modules the plugin transforms. A
 * module it does not select is left to Bun like an excluded file, so
 * `Bun.build` gets `undefined` and the runtime gets the original source and
 * loader. The options, and with them the filter, are resolved by the first
 * TypeScript module outside `node_modules`, so that module locks the runtime
 * options whether or not the filter selects it.
 *
 * @evidence contracts/common.md#principled-implementation A runtime setup gets a transform cache of its own, and the builds of one process with equal options share one; `createBunPlugin` owns the hooks and their host differences.
 * @evidence contracts/common.md#clear-and-simple-design The public signature takes options alone, and the caches are internal parameters of the delegate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts It adds no behavior beside the delegate, so a supplied cache and the real one run the same hooks.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain bundler/runtime responses, in-memory ownership, filter selection and process-session limits for the user of the entry point.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It forwards options and performs no path, filesystem or process operation.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One delegation chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The delegate's cache owns every reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The delegate's sessions open and release the caches.
 */
export function bun(options?: TtscBunOptions): BunLikePlugin {
  return createBunPlugin(
    options,
    () => createTtscTransformCache(),
    (resolved) => sharedBuildTransformCache(JSON.stringify(resolved)),
  );
}
