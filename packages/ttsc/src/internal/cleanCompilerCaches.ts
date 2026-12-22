import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../compiler/internal/sharedHost/SidecarEnvironment";
import { SingleRootConfigPlacement } from "../launcher/internal/SingleRootConfigPlacement";
import { resolveRuntimeCleanTargets } from "../launcher/internal/runtime/resolveRuntimeCleanTargets";
import { withRuntimeDirectoryLock } from "../launcher/internal/runtime/withRuntimeDirectoryLock";
import { SourceBuildCacheLayout } from "../plugin/internal/source/SourceBuildCacheLayout";
import { resolveCleanTargets } from "../plugin/internal/source/resolveCleanTargets";
import { resolveSourceBuildCachePaths } from "../plugin/internal/source/resolveSourceBuildCachePaths";
import type { SafeCacheCleanupTarget } from "./SafeCacheCleanupTarget";
import { cacheEntryExists } from "./cacheEntryExists";
import { installationAnswerTargets } from "./installationAnswerTargets";
import { metroSnapshotTargets } from "./metroSnapshotTargets";
import { resolveSafeCacheCleanupTargets } from "./resolveSafeCacheCleanupTargets";

/**
 * Remove the caches that `TtscCompiler.clean` owns, whose documentation states
 * the policy.
 *
 * Every selector is a parameter: this function reads neither `process.env` nor
 * the working directory.
 *
 * @param props.projectRoot Absolute root of the project.
 * @param props.cacheDir Absolute cache directory to remove as a whole.
 * @param props.env The complete environment of the instance, which selects the
 *   caches without a `cacheDir` and always names the caller's `GOCACHE`.
 * @returns Cache directories that were removed, as they were requested.
 * @evidence contracts/common.md#principled-implementation Explicit and default ownership select different sets, and the complete set is validated before the first removal; a caller's GOCACHE is protected in both.
 * @evidence contracts/common.md#clear-and-simple-design One operation decides whether the runtime lock is needed, then one plan and one removal follow; the compiler class only resolves its selectors.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ownership follows declared selectors and observed physical identities; a refused target fails the whole clean instead of being skipped.
 * @evidence contracts/common.md#meaningful-documentation The parameters state which selector wins and that nothing ambient is read; the public method owns the policy text.
 * @evidence contracts/portability.md#os-neutral-implementation Native path operations and native environment-name lookup are delegated to their shared owners.
 * @evidence contracts/performance.md#efficient-algorithms Workspace discovery repeats for the runtime root, a small number of manifest probes beside recursive removal of the selected trees.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A plan authorizes only the filesystem state it was made from, so none is kept.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The runtime lock is released by its owner after the removal; a failed removal is thrown and not rolled back.
 */
export function cleanCompilerCaches(props: {
  projectRoot: string;
  cacheDir: string | undefined;
  env: NodeJS.ProcessEnv;
}): string[] {
  if (props.cacheDir !== undefined) return remove(props, []);
  const { root } = resolveSourceBuildCachePaths(
    props.projectRoot,
    undefined,
    props.env,
  );
  const runtimeRoot = path.join(
    root,
    SourceBuildCacheLayout.RUNTIME_CACHE_DIRNAME,
  );
  if (!cacheEntryExists(runtimeRoot)) return remove(props, []);
  return withRuntimeDirectoryLock(runtimeRoot, (sustain) => {
    sustain();
    // The runtime directories of runs no process still owns.
    return remove(props, resolveRuntimeCleanTargets(root).targets);
  });
}

/** Validate the complete deletion set, then remove it. */
function remove(
  props: Parameters<typeof cleanCompilerCaches>[0],
  runtimeTargets: readonly string[],
): string[] {
  const { cacheDir, env, projectRoot } = props;
  const targets = [
    // An explicit directory is removed as a whole, like `ttsc clean --cache-dir`
    // does. Otherwise only the ttsc-owned subdirectories are, so a possibly
    // shared root survives.
    ...(cacheDir !== undefined
      ? [
          cacheDir,
          path.join(projectRoot, "node_modules", ".ttsc"),
          path.join(projectRoot, ".ttsc"),
        ]
      : resolveCleanTargets(projectRoot, undefined, env)),
    // ttsx keeps single-root configs below the project's config whatever the
    // cache directory is.
    ...SingleRootConfigPlacement.cleanTargets(projectRoot),
    ...installationAnswerTargets(projectRoot),
    ...metroSnapshotTargets(projectRoot),
    ...runtimeTargets,
  ];
  const goCache = SidecarEnvironment.read(env, "GOCACHE")?.trim();
  return removeExistingDirectories(
    resolveSafeCacheCleanupTargets(
      projectRoot,
      targets,
      {},
      goCache && goCache !== "off" ? [path.resolve(projectRoot, goCache)] : [],
    ),
  );
}

function removeExistingDirectories(
  directories: readonly SafeCacheCleanupTarget[],
): string[] {
  const removed: string[] = [];
  const visited = new Set<string>();
  for (const directory of directories) {
    if (visited.has(directory.path)) continue;
    visited.add(directory.path);
    if (!directory.exists || !cacheEntryExists(directory.path)) continue;
    fs.rmSync(directory.path, { recursive: true, force: true });
    removed.push(directory.requestedPath);
  }
  return removed;
}
