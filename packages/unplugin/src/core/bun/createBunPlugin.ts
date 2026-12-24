import fs from "node:fs/promises";

import { isTransformTarget } from "../isTransformTarget";
import type { ResolvedTtscUnpluginOptions } from "../options/ResolvedTtscUnpluginOptions";
import { resolveOptions } from "../options/resolveOptions";
import { bunTypeScriptTransformSourcePattern } from "../source/bunTypeScriptTransformSourcePattern";
import { typescriptTransformBunLoader } from "../source/typescriptTransformBunLoader";
import type { TtscSharedBuildTransformCache } from "../transform/cache/TtscSharedBuildTransformCache";
import type { TtscTransformCache } from "../transform/cache/TtscTransformCache";
import { beginTtscTransformBuild } from "../transform/cache/beginTtscTransformBuild";
import { transformTtsc } from "../transform/transformTtsc";
import { inlineSourceMap } from "../transform/utils/inlineSourceMap";
import type { BunLikeBuild } from "./BunLikeBuild";
import type { BunLikePlugin } from "./BunLikePlugin";
import type { BunLoader } from "./BunLoader";
import type { TtscBunLoaderOptions } from "./TtscBunLoaderOptions";
import type { TtscBunOptions } from "./TtscBunOptions";
import { createBunFilter } from "./createBunFilter";

/** Resolve {@link TtscBunOptions} to a plain options object (or `undefined`). */
function resolveBunOptions(
  options?: TtscBunOptions,
): TtscBunLoaderOptions | undefined {
  return typeof options === "function" ? options() : options;
}

/**
 * Create the plugin that `bun` exposes, over the transform caches its caller
 * supplies.
 *
 * Under `Bun.build`, excluded files and no-op transforms return `undefined` so
 * the next loader retains ownership, and so do entries of `BuildConfig.files`.
 * The runtime `Bun.plugin()` API has no `onStart` and rejects an undefined
 * `onLoad` result, so there every module left to Bun returns its original
 * source and loader.
 *
 * @param options The plugin's options, read at the first project module.
 * @param createCache Opens the cache of one runtime setup.
 * @param openShared Opens the cache and lease every build with equal options
 *   shares, because `Bun.build` sets the plugin up again for each build
 *   (samchon/ttsc#2568).
 * @evidence contracts/common.md#principled-implementation
 *   Host hook presence distinguishes a runtime session from bundler builds.
 *   Disk inputs the filter selects enter the shared project transform;
 *   in-memory bundler entries and unselected modules remain Bun-owned, and
 *   runtime responses always retain the TypeScript parser.
 * @evidence contracts/common.md#clear-and-simple-design
 *   Setup owns hooks and one session; source inclusion, option normalization,
 *   filter compilation, transformation and source-map encoding remain delegated
 *   to their shared owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The runtime's original-source response implements Bun's required object
 *   onLoad response for every module left to Bun. Hook absence and files
 *   ownership are real host differences, not overlapping-loader patches or
 *   special treatment of fixture paths.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain bundler/runtime responses and in-memory ownership;
 *   the public `bun` documents options, sessions and wiring for users.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node reads native delivered paths. Bun's in-memory key comparison separately
 *   models separator/drive-letter normalization on Windows while preserving
 *   component case and relative spelling rather than treating keys as disk paths.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A Set indexes F in-memory keys once at setup; a delivery performs a path-length
 *   lookup and reads S source bytes only for its disk input. A module the
 *   filter skips costs one predicate call and a source read at runtime, and no
 *   transform. First project loads also normalize the option overlay.
 *   Delegated transform work includes cache identity/validation,
 *   input/directory/byte proofs, misses' native compile and source-map encoding;
 *   source-file length alone does not bound it.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The first project TypeScript load resolves options and compiles the filter
 *   once, and every later load reuses both. One cache shares a validated
 *   project generation across deliveries and across builds with equal options;
 *   each build opens a delivery pass that proves it again, while a runtime
 *   retains its immutable module-load session.
 *   Coherent local output with unavailable observation shares first deliveries
 *   only inside this nonwatching pass through the common proof owner; no
 *   persistent host cache or shared publication can retain it.
 *   Setup snapshots the in-memory key population; changing host files/options
 *   is not authorized merely by an unchanged path or previously quiet callback.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Setup owns the F-key matcher, resolved options and compiled filter, and a
 *   runtime one its cache. A build holds the shared lease from its first project
 *   module to its end, after which the lease reclaims the cache; it does not
 *   cancel a running native compile, and the host still owns setup closures.
 *   Runtime retention is intended for the process session because this branch
 *   has no teardown hook. Key/option/project bytes have no fixed package-wide cap.
 */
export function createBunPlugin(
  options: TtscBunOptions | undefined,
  createCache: () => TtscTransformCache,
  openShared: (
    options: ResolvedTtscUnpluginOptions,
  ) => TtscSharedBuildTransformCache,
): BunLikePlugin {
  return {
    name: "ttsc-unplugin",
    setup(build) {
      // Resolve options lazily on the first transformable TypeScript load.
      // Runtime registration may replace its pending configuration at any time
      // before then; the provider form must observe that last update without
      // installing a second shadowing loader. The filter belongs to those
      // options, so it is compiled in the same step and never read earlier.
      let session:
        | {
            options: ReturnType<typeof resolveOptions>;
            accepts: ((file: string) => boolean) | undefined;
          }
        | undefined;
      const getSession = () => {
        if (session === undefined) {
          const supplied = resolveBunOptions(options);
          session = {
            options: resolveOptions(supplied),
            accepts: createBunFilter(supplied?.filter),
          };
        }
        return session;
      };
      const runtime = build.onStart === undefined;
      const ownsInMemoryFile = createBunInMemoryFileMatcher(build);
      let started = false;
      let shared: TtscSharedBuildTransformCache | undefined;
      let runtimeCache: TtscTransformCache | undefined;
      let held = false;
      // The cache of the current session, opened by its first project module.
      const openCache = (
        resolved: ResolvedTtscUnpluginOptions,
      ): TtscTransformCache => {
        // Bun.plugin() has no onStart callback, but one setup invocation
        // belongs to exactly one runtime process and module-loading session.
        // Its first module opens that session's only pass, so later first
        // deliveries share a settled generation proof and compare their own
        // source instead of repeating the complete snapshot validation.
        const cache = runtime
          ? (runtimeCache ??= createCache())
          : (shared ??= openShared(resolved)).cache;
        if (started) return cache;
        started = true;
        if (!runtime && !held) {
          held = true;
          shared!.lease.acquire();
        }
        beginTtscTransformBuild(cache);
        return cache;
      };
      build.onStart?.(() => {
        started = false;
      });
      if (!runtime) {
        build.onEnd?.(() => {
          if (!held) return;
          held = false;
          shared!.lease.release();
        });
      }
      build.onLoad(
        { filter: bunTypeScriptTransformSourcePattern },
        async (args) => {
          if (!runtime && ownsInMemoryFile(args.path)) {
            return undefined;
          }
          if (!isTransformTarget(args.path)) {
            if (!runtime) return undefined;
            return {
              contents: await fs.readFile(args.path, "utf8"),
              loader: bunLoaderFor(args.path),
            };
          }
          const loader = bunLoaderFor(args.path);
          const { options: transformOptions, accepts } = getSession();
          if (accepts !== undefined && !accepts(args.path)) {
            if (!runtime) return undefined;
            return {
              contents: await fs.readFile(args.path, "utf8"),
              loader: bunLoaderFor(args.path),
            };
          }
          const source = await fs.readFile(args.path, "utf8");
          // Bun has no dependency subscription API or reusable build result
          // cache. Builds are one-shot; runtime registration owns one immutable
          // module-load session. Withdraw our owned generation cache when a
          // fresh delivery cannot qualify reuse, without inventing watch inputs.
          const result = await transformTtsc(
            args.path,
            source,
            transformOptions,
            undefined,
            openCache(transformOptions),
            {
              // The path this loader just read from disk is the file's own.
              exactPath: true,
              watching: false,
              // Bun has no reusable host module cache inside this immutable
              // build/runtime session. The common core owns generation eviction
              // and pass-only reuse; withdrawing it here recompiles every module
              // when Bun cannot supply synchronous observation (#1712, #1713).
              markVolatile: () => {},
            },
          );
          if (result !== undefined) {
            return { contents: inlineSourceMap(result), loader };
          }
          return runtime ? { contents: source, loader } : undefined;
        },
      );
    },
  };
}

/**
 * Pick the Bun loader recorded beside the matched extension in the shared
 * source table. Reaching this function without a table entry would mean Bun
 * invoked a callback whose registration filter did not match.
 */
function bunLoaderFor(filePath: string): BunLoader {
  const loader = typescriptTransformBunLoader(filePath);
  if (loader === undefined) {
    throw new Error(`Bun delivered an unsupported source path: ${filePath}`);
  }
  return loader;
}

/**
 * Create a stable ownership matcher for Bun's `BuildConfig.files` map.
 *
 * Bun preserves relative `files` keys in the corresponding `onLoad` path.
 * Preserve relative versus absolute spelling and dot segments exactly. Windows
 * normalizes separators and drive-letter case, but not component case. No path
 * is resolved against cwd, so `process.chdir()` cannot change ownership.
 */
function createBunInMemoryFileMatcher(
  build: BunLikeBuild,
): (file: string) => boolean {
  const files = build.config?.files;
  if (files === undefined) return () => false;
  const identities = new Set(Object.keys(files).map(bunPathIdentityKey));
  return (file) => identities.has(bunPathIdentityKey(file));
}

/**
 * Normalize the path forms Bun equates for its in-memory file map.
 *
 * Bun normalizes Windows separators and drive-letter case, but preserves path
 * component case, relative versus absolute spelling, and dot segments. A
 * filesystem identity key is broader and would suppress real disk transforms.
 */
function bunPathIdentityKey(file: string): string {
  if (process.platform !== "win32") return file;
  return file
    .replace(/\\/g, "/")
    .replace(
      /^([a-z]):/i,
      (_match, drive: string) => `${drive.toLowerCase()}:`,
    );
}
