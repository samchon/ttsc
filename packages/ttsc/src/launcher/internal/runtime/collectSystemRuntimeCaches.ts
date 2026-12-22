import fs from "node:fs";
import path from "node:path";

import { RuntimeTrash } from "../../../internal/RuntimeTrash";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { CachePrunePolicy } from "../../../plugin/internal/source/CachePrunePolicy";
import { SourceBuildCacheLayout } from "../../../plugin/internal/source/SourceBuildCacheLayout";
import { isCacheCollectionDue } from "../../../plugin/internal/source/isCacheCollectionDue";
import { removeStagingLeftovers } from "../../../plugin/internal/source/removeStagingLeftovers";
import { DependencyBuildLockProtocol } from "./DependencyBuildLockProtocol";
import { ProcessOwnedDirectory } from "./ProcessOwnedDirectory";
import { collectIdleDependencyBuildLock } from "./collectIdleDependencyBuildLock";
import { systemRuntimeRunCanChange } from "./systemRuntimeRunCanChange";
import { systemRuntimeRunTree } from "./systemRuntimeRunTree";
import { withRuntimeDirectoryLock } from "./withRuntimeDirectoryLock";

/**
 * Collect the system ttsx caches of projects that no longer run, once a day.
 *
 * A project whose workspace refuses the default cache keeps one below the
 * system temporary directory, named by its root (`systemRuntimeCachePath`). A
 * cache prunes its own parts, but a deleted or moved project never runs again,
 * so its cache would stay for good (samchon/ttsc#2862).
 *
 * Every run takes the cache's lock, which renews the lock directory. A cache
 * whose lock nobody took for the entry age is retired by one rename into the
 * trash of `cacheDir`, under that lock, unless a run in it may be alive or a
 * project lies in it. Its lock directory stays as the coordination point and
 * goes by a later pass, once it has been idle for the entry age without its
 * cache. A pass killed at any step leaves the rest to the next one. A project
 * that returns while its cache is retired fails that run at most and starts
 * from an empty cache.
 *
 * Failures are swallowed, since a collection must never fail the launch that
 * triggered it. A cache of another user refuses the rename and stays.
 *
 * @param cacheDir The pinned system cache of the current run.
 * @param projectRoots The projects whose trees must stay untouched.
 * @param now The time of the pass, in milliseconds.
 * @evidence contracts/common.md#principled-implementation The lock every run takes proves the last use, and ownership, native identity and project markers are read again under that lock before the rename.
 * @evidence contracts/common.md#clear-and-simple-design One pass visits the siblings; retirement, ownership and lock recovery keep their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A live, unknown or foreign run keeps its whole cache, and a lock is removed only by a non-recursive removal that refuses held state.
 * @evidence contracts/common.md#meaningful-documentation The prose states why siblings remain, what proves them idle and what an interrupted pass leaves.
 * @evidence contracts/portability.md#os-neutral-implementation Native entries tell directories from links, and a refused rename leaves the cache in place on every platform.
 * @evidence contracts/performance.md#efficient-algorithms A recent marker costs one read. A due pass costs one listing and one metadata read per sibling; only an idle one is examined, and its files are deleted by the trash's drain.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each pass needs the current state.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Caches and locks leave after thirty idle days, once a day; the trash has its own limit.
 */
export function collectSystemRuntimeCaches(
  cacheDir: string,
  projectRoots: readonly string[],
  now: number = Date.now(),
): void {
  const parent = path.dirname(cacheDir);
  try {
    if (
      !isCacheCollectionDue(
        parent,
        CachePrunePolicy.GC_MARKER_FILE,
        now,
        CachePrunePolicy.GC_INTERVAL_MS,
        undefined,
      )
    )
      return;
    for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
      const [, key, lock] = /^([0-9a-f]{16})(\.lock)?$/.exec(entry.name) ?? [];
      if (
        key === undefined ||
        key === path.basename(cacheDir) ||
        !entry.isDirectory()
      )
        continue;
      try {
        const sibling = path.join(parent, key);
        if (lock === undefined)
          retireCache(sibling, cacheDir, projectRoots, now);
        else if (!fs.existsSync(sibling)) removeLock(`${sibling}.lock`, now);
      } catch {
        // Held, refused or removed already.
      }
    }
    // A pass killed while it wrote the marker below left its staging file.
    removeStagingLeftovers(parent);
    SourceBuildCacheLayout.replaceCacheMetadataFile(
      path.join(parent, CachePrunePolicy.GC_MARKER_FILE),
      `${now}\n`,
    );
  } catch {
    // Collection is opportunistic; the launch proceeds when it fails.
  }
}

/** Retire one cache whose lock nobody took for the entry age. */
function retireCache(
  cache: string,
  cacheDir: string,
  projectRoots: readonly string[],
  now: number,
): void {
  const lock = `${cache}.lock`;
  const locked = fs.lstatSync(lock, { throwIfNoEntry: false });
  if (!isIdle(locked ?? fs.lstatSync(cache), now)) return;
  if (locked !== undefined) {
    // A holder that cannot be proven dead would be waited for.
    collectIdleDependencyBuildLock(lock, now);
    if (
      fs.existsSync(
        path.join(lock, DependencyBuildLockProtocol.DEP_BUILD_LOCK_CURRENT_DIR),
      )
    )
      return;
  }
  const canChange = (directory: string): boolean =>
    systemRuntimeRunCanChange(directory, cache, projectRoots);
  // The lock's own checks require the cache at release, when it is gone.
  withRuntimeDirectoryLock(cache, () => {
    if (!systemTempOutsideProject.allowsChild(cache, projectRoots)) return;
    const runs = path.join(
      cache,
      SourceBuildCacheLayout.RUNTIME_PROJECT_DIRNAME,
    );
    if (fs.existsSync(runs))
      for (const name of fs.readdirSync(runs)) {
        const run = path.join(runs, name);
        const ownership = ProcessOwnedDirectory.ownership(run);
        if (
          (ownership !== "abandoned" && ownership !== "unowned") ||
          systemRuntimeRunTree(run, canChange) === "protected"
        )
          return;
      }
    RuntimeTrash.retire(cache, cacheDir, (directory) =>
      systemRuntimeRunCanChange(directory, cacheDir, projectRoots),
    );
  });
}

/** Remove a lock directory whose cache is gone, once it holds nothing. */
function removeLock(lock: string, now: number): void {
  if (!isIdle(fs.lstatSync(lock), now)) return;
  collectIdleDependencyBuildLock(lock, now);
  const retired = path.join(
    lock,
    DependencyBuildLockProtocol.DEP_BUILD_LOCK_RETIRED_DIR,
  );
  if (fs.existsSync(retired)) fs.rmdirSync(retired);
  fs.rmdirSync(lock);
}

function isIdle(stats: fs.Stats, now: number): boolean {
  return now - stats.mtimeMs > CachePrunePolicy.ENTRY_MAX_AGE_MS;
}
