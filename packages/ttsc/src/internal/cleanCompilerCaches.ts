import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../compiler/internal/sharedHost/SidecarEnvironment";
import { SingleRootConfigPlacement } from "../launcher/internal/SingleRootConfigPlacement";
import { resolveRuntimeCleanTargets } from "../launcher/internal/runtime/resolveRuntimeCleanTargets";
import { withRuntimeDirectoryLock } from "../launcher/internal/runtime/withRuntimeDirectoryLock";
import { SourceBuildCacheLayout } from "../plugin/internal/source/SourceBuildCacheLayout";
import { assertNoPluginBuildRuns } from "../plugin/internal/source/assertNoPluginBuildRuns";
import { resolveCleanTargets } from "../plugin/internal/source/resolveCleanTargets";
import { resolveSourceBuildCachePaths } from "../plugin/internal/source/resolveSourceBuildCachePaths";
import type { SafeCacheCleanupTarget } from "./SafeCacheCleanupTarget";
import { cacheEntryExists } from "./cacheEntryExists";
import { installationAnswerTargets } from "./installationAnswerTargets";
import { metroSnapshotTargets } from "./metroSnapshotTargets";
import { resolveSafeCacheCleanupTargets } from "./resolveSafeCacheCleanupTargets";
import { unpluginStateTargets } from "./unpluginStateTargets";

/**
 * Remove the caches of a project, for `TtscCompiler.clean`, whose documentation
 * states the policy, and for the `ttsc clean` command.
 *
 * Every selector is a parameter: this function reads neither `process.env` nor
 * the working directory.
 *
 * @param props.projectRoot Absolute root of the project.
 * @param props.cacheDir Absolute cache directory to remove as a whole.
 * @param props.env The complete environment of the instance, which selects the
 *   caches without a `cacheDir` and always names the caller's `GOCACHE`.
 * @param props.others Names directories outside the project to remove with its
 *   own. It is asked only when no `cacheDir` is named.
 * @param props.userDirectory Names the directory in which the bundler adapters
 *   keep compiles for all sessions of the user; the one they use by default.
 * @returns Cache directories that were removed, as they were requested, and the
 *   run directories kept because their run may still be in progress.
 * @evidence contracts/common.md#principled-implementation Explicit and default ownership select different sets, and the complete set is validated before the first removal, also against a plugin build that still runs in it; a caller's GOCACHE is protected in both.
 * @evidence contracts/common.md#clear-and-simple-design One operation decides whether the runtime lock is needed, then one plan and one removal follow; the compiler class and the command only resolve their selectors, so neither can miss a cache the other removes.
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
  others?: () => readonly string[];
  userDirectory?: (projectRoot: string) => string;
}): { kept: string[]; removed: string[] } {
  const unlocked = () => ({ kept: [], removed: remove(props, []) });
  if (props.cacheDir !== undefined) return unlocked();
  const { root } = resolveSourceBuildCachePaths(
    props.projectRoot,
    undefined,
    props.env,
  );
  const runtimeRoot = path.join(
    root,
    SourceBuildCacheLayout.RUNTIME_CACHE_DIRNAME,
  );
  if (!cacheEntryExists(runtimeRoot)) return unlocked();
  return withRuntimeDirectoryLock(runtimeRoot, (sustain) => {
    sustain();
    // The runtime directories of runs no process still owns. A run that may
    // still be in progress keeps its own.
    const { kept, targets } = resolveRuntimeCleanTargets(root);
    return { kept, removed: remove(props, targets) };
  });
}

/** Validate the complete deletion set, then remove it. */
function remove(
  props: Parameters<typeof cleanCompilerCaches>[0],
  runtimeTargets: readonly string[],
): string[] {
  const { cacheDir, env, projectRoot } = props;
  const targets = [
    // An explicit directory is removed as a whole. Otherwise only the
    // ttsc-owned subdirectories are, so a possibly shared root survives.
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
    ...unpluginStateTargets(projectRoot, props.userDirectory),
    ...runtimeTargets,
    ...(cacheDir === undefined ? (props.others?.() ?? []) : []),
  ];
  // One directory that equals or contains the project refuses them all, before
  // the first is removed. The caller's Go cache stays even where a name of ttsc
  // overlaps it.
  const goCache = SidecarEnvironment.read(env, "GOCACHE")?.trim();
  const directories = resolveSafeCacheCleanupTargets(
    projectRoot,
    targets,
    {},
    goCache && goCache !== "off" ? [path.resolve(projectRoot, goCache)] : [],
  );
  for (const directory of directories) assertNoPluginBuildRuns(directory.path);
  return removeExistingDirectories(directories);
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
