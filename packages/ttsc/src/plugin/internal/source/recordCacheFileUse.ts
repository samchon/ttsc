import fs from "node:fs";
import path from "node:path";

import { CachePrunePolicy } from "./CachePrunePolicy";

/**
 * Record a use of a single-file cache entry by setting its modification time,
 * which `pruneCacheFileRoot` reads as its last use. A hit that cannot record it
 * still answers: the entry may then age out a use early and be computed again.
 *
 * A recent use stands for this one (`CachePrunePolicy.isUseDue`), so a load
 * repeated within minutes writes nothing (samchon/ttsc#2787).
 *
 * Pre-existing symbolic or multiply linked entries and redirected record
 * directories are left untouched (#3195). The later path-based utimes
 * is a separate operation, not an atomic inode-identity check against
 * replacement.
 *
 * @evidence contracts/common.md#principled-implementation A successful cache hit advances the file's mtime used by age/LRU pruning; a failed refresh cannot invalidate an already obtained answer.
 * @evidence contracts/common.md#clear-and-simple-design This helper changes only usage metadata and leaves answer validation to the reader and eviction to the collector.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual hit usage drives the timestamp, without recognized keys, expected answers or foreign API patches.
 * @evidence contracts/common.md#meaningful-documentation Separate native paragraphs explain failed-refresh consequences and pre-existing alias rejection without confusing usage metadata with answer validity.
 * @evidence contracts/portability.md#os-neutral-implementation Node utimes uses native file timestamp semantics; callers supply an owned cache entry and failures are tolerated rather than assuming a platform's open-file permissions.
 * @evidence contracts/performance.md#efficient-algorithms One entry probe, then only for a due refresh one parent probe and at most one timestamp update. No answer bytes are rewritten.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The owning reader validates equivalent answers; this helper merely records a completed hit.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Best-effort mtime updates influence the collector's age/LRU policy using the current wall clock; skipped/failed refreshes or clock changes do not guarantee postponement. This helper retains no handle and provides no storage-size bound.
 */
export function recordCacheFileUse(file: string): void {
  try {
    const stats = fs.lstatSync(file);
    // A restored cache can contain aliases to an unrelated inode. Do not
    // refresh their metadata merely because a reader obtained a valid answer.
    if (!stats.isFile() || stats.isSymbolicLink() || stats.nlink !== 1) return;
    const now = new Date();
    if (
      CachePrunePolicy.isUseDue(stats.mtimeMs, now.getTime()) &&
      fs.lstatSync(path.dirname(file)).isDirectory()
    )
      fs.utimesSync(file, now, now);
  } catch {
    // The entry was removed or cannot be touched; the answer stands.
  }
}
