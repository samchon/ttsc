import fs from "node:fs";
import path from "node:path";

import { SourceBuildCacheLayout } from "../../plugin/internal/source/SourceBuildCacheLayout";
import { resolveSourceBuildCachePaths } from "../../plugin/internal/source/resolveSourceBuildCachePaths";

/**
 * Where ttsx places the config of a checked single-root build on disk.
 *
 * The config's ancestors must meet the same dependency installations as the
 * owning config's, or the compiler would search other `@types` than the owning
 * project does (`KeptPrivateConfig.preservesTypeSearch`). A run's cache root,
 * which `--cache-dir` or `TTSC_CACHE_DIR` can move anywhere, cannot promise
 * that, so the place is the owning config's default cache root: its own
 * `node_modules/.cache/ttsc` when it has `node_modules`, or else the one its
 * workspace selects. That root is ttsc's whatever the run's cache root is, so
 * the configs kept there are collected where they are kept, and `ttsc clean`
 * removes them with the project's other caches.
 *
 * @evidence contracts/common.md#principled-implementation The type-search constraint fixes the place at the owning config's default cache root; collection and clean follow the place instead of moving the config where its type search would change.
 * @evidence contracts/common.md#clear-and-simple-design One owner answers the placement for the build, its collection and clean.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The default layout is computed for the owning config's own directory, never borrowed from a caller-named cache root.
 * @evidence contracts/common.md#meaningful-documentation Native prose states why the place cannot follow the run's cache root and who collects it.
 * @evidence contracts/portability.md#os-neutral-implementation node:path builds every coordinate and lstat observes the dependency directory without following it.
 * @evidence contracts/performance.md#efficient-algorithms One lstat, plus the shared default root discovery when the directory has no node_modules.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A path query computes nothing worth reusing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Paths only; the collection it enables bounds the stored configs.
 */
export namespace SingleRootConfigPlacement {
  /**
   * The cache root a checked single-root config is placed in, below the owning
   * config.
   *
   * @param configDir The owning config's directory.
   * @returns The default cache root of that directory.
   * @evidence contracts/common.md#principled-implementation A directory with its own node_modules takes its own default root; another takes the default root its workspace selects.
   * @evidence contracts/common.md#clear-and-simple-design One branch on the dependency directory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No environment override is read, since the type search, not the run, fixes the place.
   * @evidence contracts/common.md#meaningful-documentation The parameter and result are described.
   * @evidence contracts/portability.md#os-neutral-implementation lstat does not follow a linked node_modules.
   * @evidence contracts/performance.md#efficient-algorithms One lstat, plus default root discovery without node_modules.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A path query.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource is acquired.
   */
  export function checkedDirectory(configDir: string): string {
    return fs.lstatSync(
      path.join(configDir, SourceBuildCacheLayout.NODE_MODULES_DIRNAME),
      { throwIfNoEntry: false },
    ) === undefined
      ? resolveSourceBuildCachePaths(configDir, undefined, {}).root
      : SourceBuildCacheLayout.defaultWorkspaceCachePath(
          path.join(
            configDir,
            SourceBuildCacheLayout.NODE_MODULES_DIRNAME,
            ".cache",
            SourceBuildCacheLayout.TTSC_CACHE_DIRNAME,
          ),
        );
  }

  /**
   * The part of {@link checkedDirectory} that keeps the configs of builds stored
   * in the runtime build store between runs.
   *
   * @param configDir The owning config's directory.
   * @returns The `ttsx-configs` directory of that root.
   * @evidence contracts/common.md#principled-implementation The kept configs share the single-file part the layout declares for them.
   * @evidence contracts/common.md#clear-and-simple-design One join over checkedDirectory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The layout constant names the part.
   * @evidence contracts/common.md#meaningful-documentation The parameter and result are described.
   * @evidence contracts/portability.md#os-neutral-implementation node:path joins the part.
   * @evidence contracts/performance.md#efficient-algorithms checkedDirectory's cost and one join.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A path query.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource is acquired.
   */
  export function keptDirectory(configDir: string): string {
    return path.join(
      checkedDirectory(configDir),
      SourceBuildCacheLayout.RUNTIME_CONFIG_CACHE_DIRNAME,
    );
  }

  /**
   * What `ttsc clean` removes for the configs kept below `configDir`: their
   * directory, or nothing when no default root can be selected there.
   *
   * @param configDir The cleaned project's config directory.
   * @returns The kept-config directory, or an empty list.
   * @evidence contracts/common.md#principled-implementation Clean names the same directory the build keeps configs in.
   * @evidence contracts/common.md#clear-and-simple-design A list the clean lanes spread into their targets.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused default root yields no target rather than a guessed one; the clean transaction still validates every target.
   * @evidence contracts/common.md#meaningful-documentation The parameter, the result and the empty case are described.
   * @evidence contracts/portability.md#os-neutral-implementation keptDirectory's native path work.
   * @evidence contracts/performance.md#efficient-algorithms keptDirectory's cost.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A path query.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No resource is acquired.
   */
  export function cleanTargets(configDir: string): string[] {
    try {
      return [keptDirectory(configDir)];
    } catch {
      return [];
    }
  }
}
