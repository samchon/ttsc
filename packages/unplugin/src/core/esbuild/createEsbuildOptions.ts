import fs from "node:fs";
import path from "node:path";
import type { UnpluginOptions } from "unplugin";

import type { HostWatchBridge } from "../bridge/HostWatchBridge";
import { MANAGED_PROJECT_RECORDS } from "../bridge/MANAGED_PROJECT_RECORDS";
import { fallbackToolDirectoryLocation } from "../bridge/fallbackToolDirectoryLocation";
import { hostToolDirectory } from "../bridge/hostToolDirectory";
import { openHostWatchBridge } from "../bridge/openHostWatchBridge";
import { registerProjectRecord } from "../bridge/registerProjectRecord";
import type { ResolvedTtscUnpluginOptions } from "../options/ResolvedTtscUnpluginOptions";
import { typescriptTransformSourcePattern } from "../source/typescriptTransformSourcePattern";
import type { TtscSharedBuildTransformCache } from "../transform/cache/TtscSharedBuildTransformCache";
import { sharedBuildTransformCache } from "../transform/cache/sharedBuildTransformCache";
import { transformTtsc } from "../transform/transformTtsc";
import { inlineSourceMap } from "../transform/utils/inlineSourceMap";
import type { TtscProjectRegistration } from "../transform/watch/TtscProjectRegistration";
import { createEsbuildBuildLifecycle } from "./createEsbuildBuildLifecycle";

/**
 * The esbuild adapter: its native loader owns the transform and the
 * registration of the project's record, independent of unplugin's hook order.
 *
 * Esbuild watches each module and the project's record, which the bridge moves
 * when an input changes. Esbuild keeps one watch state per path for a whole
 * build, taken from the last loader result that named the path (evanw/esbuild
 * internal/fs), which is why the compiler's inputs themselves were never a
 * channel it could take: an edit landing after one module's loader returned and
 * before another's did was the second module's baseline, and the first module's
 * edit was masked, with no rebuild ever (samchon/ttsc#1463). The record is
 * named by every module's result with one content, the generation's state, so
 * no result masks another.
 *
 * Esbuild tells a plugin nothing about whether its context watches, so each
 * context opens its own root-anchored bridge for a one-shot `build()` as well,
 * and closes it when that context is disposed, which `build()` reports at its
 * end.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The native file loader returns source, parser/map and available project
 *   record dependencies together; record-write failure follows the shared
 *   reporting boundary rather than guaranteeing a record channel. Start opens
 *   a delivery pass and the bridge's change
 *   sequence, and each delivery writes the record of the generation it read;
 *   error responses retain prior dependencies so failed builds can observe their
 *   repair.
 * @evidence contracts/common.md#clear-and-simple-design
 *   Setup owns lifecycle registration and loader responses; shared transform and
 *   record helpers retain compilation, validation and observation responsibility.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The adapter uses esbuild's onLoad/watchFiles/onDispose API. Previous dependency
 *   retention covers real failed loads rather than inventing a successful result.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain esbuild's baseline behavior and absent watch-mode
 *   capability; lifecycle/error comments and tag separation follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Native resolution anchors absWorkingDir/cwd; Node reads delivered disk files.
 *   Host-local or accepted user fallback records avoid temporary-path assumptions,
 *   while the shared observer owns native watch and filesystem identity differences.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A delivery reads S source bytes and indexes/copies its dependency set.
 *   Delegated work includes current generation identity/validation/native compile
 *   misses, record serialization/writes, watch registration and map encoding.
 *   Previous maps follow M loaded file keys and their dependency populations;
 *   path/error/message text and input proof bytes are not bounded by M alone.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Contexts with equal options share one cache, also one after another. Build
 *   start opens a delivery pass that re-proves its generation, and transform validity
 *   uses generation inputs. Each setup owns its own root-anchored bridge and
 *   pass token so concurrent contexts with distinct working directories never
 *   clobber each other's pass tokens or share an observer anchored at another
 *   root. Owner identity prevents a setup that never started from releasing
 *   another context's cache.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Active started contexts own shared cache retention, while each setup owns
 *   and closes its own root-anchored bridge on `onDispose` (with rejection
 *   suppressed) so disposing one context releases its observer immediately
 *   without waiting for unrelated sibling contexts. After the last started
 *   `onDispose` the lease reclaims the shared cache; hooks do not await native
 *   cleanup or cancel running compiles. Previous lists remain with host-owned setup closures, without a
 *   fixed entry or byte cap. A setup that never started acquires no counted
 *   cache ownership or bridge and its dispose cannot release another context's
 *   cache.
 */
export function createEsbuildOptions(
  options: ResolvedTtscUnpluginOptions,
  includes: (file: string) => boolean,
  openBridge: typeof openHostWatchBridge = openHostWatchBridge,
  transform: typeof transformTtsc = transformTtsc,
  /** The cache and lease every esbuild plugin with equal options shares. */
  shared: TtscSharedBuildTransformCache = sharedBuildTransformCache(
    JSON.stringify(options),
  ),
): UnpluginOptions {
  const { cache } = shared;
  const lifecycle = createEsbuildBuildLifecycle(shared);
  return {
    name: "ttsc-unplugin",
    esbuild: {
      setup(build) {
        const root = path.resolve(
          build.initialOptions.absWorkingDir ?? process.cwd(),
        );
        let bridge: HostWatchBridge | undefined;
        // The bridge's change sequence when this context's current pass opened,
        // which every delivery of its pass is registered against (samchon/ttsc#1460).
        let passStartedAt: number | undefined;
        // Setup can fail validation without receiving onDispose. Acquire only
        // at onStart, and retain a generation while another owner is active.
        build.onStart(() => {
          lifecycle.start(build);
          // No record is proven here: esbuild keeps no cache of a loader's
          // result, so every build runs every module through the loader,
          // and each delivery writes the record of the generation it read.
          passStartedAt = bridge?.begin();
        });
        build.onDispose(() => {
          const open = bridge;
          bridge = undefined;
          passStartedAt = undefined;
          open?.close().catch(() => undefined);
          lifecycle.dispose(build);
        });
        // The record each module's last result named, kept through a failed
        // load so the repair is observed by the same context.
        const previous = new Map<string, string[]>();
        build.onLoad(
          { filter: typescriptTransformSourcePattern, namespace: "file" },
          async ({ path: file }) => {
            if (!includes(file)) return;
            const watchFiles = new Set<string>([file]);
            const activeBridge = (bridge ??= openBridge(root));
            const startedAt = (passStartedAt ??= activeBridge.begin());
            const register = (registration: TtscProjectRegistration) =>
              registerProjectRecord({
                addWatchFile: (input) => watchFiles.add(input),
                ...(bridge === activeBridge
                  ? { bridge: { instance: activeBridge, startedAt } }
                  : {}),
                registration,
              });
            let contents: string;
            let errors;
            try {
              const source = await fs.promises.readFile(file, "utf8");
              const fallback = fallbackToolDirectoryLocation(root);
              const result = await transform(
                file,
                source,
                options,
                undefined,
                cache,
                {
                  // esbuild's `path` is the file's own, its query held apart.
                  exactPath: true,
                  project: {
                    register,
                    session: activeBridge,
                    toolDirectory: hostToolDirectory(root),
                    // esbuild takes a record anywhere, and cannot say whether
                    // it watches (samchon/ttsc#1480).
                    ...(fallback === undefined
                      ? {}
                      : {
                          [MANAGED_PROJECT_RECORDS]: "fallbackToolDirectory",
                          fallbackToolDirectory: fallback,
                        }),
                  },
                },
              );
              contents =
                result === undefined ? source : inlineSourceMap(result);
            } catch (error) {
              for (const input of previous.get(file) ?? [])
                watchFiles.add(input);
              // Returning errors with dependencies lets an initially failing
              // build observe its repair; throwing discards those channels.
              errors = [
                {
                  text: error instanceof Error ? error.message : String(error),
                  detail: error,
                },
              ];
              contents = "";
            }
            const dependencies = [...watchFiles];
            previous.set(file, dependencies);
            return {
              contents,
              errors,
              loader: file.endsWith(".tsx") ? "tsx" : "ts",
              resolveDir: path.dirname(file),
              watchFiles: dependencies,
            };
          },
        );
      },
    },
  };
}
