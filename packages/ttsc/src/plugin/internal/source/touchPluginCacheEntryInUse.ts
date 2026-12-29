import fs from "node:fs";
import path from "node:path";

import { CachePrunePolicy } from "./CachePrunePolicy";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";

interface RecentTouch {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly recorded: number;
}

const MAX_RECENT_TOUCHES = 256;
const recentTouches = new Map<string, RecentTouch>();

/**
 * Mark the plugin cache entry holding `binary` as used now, when the binary
 * lives in one.
 *
 * The cache's collector considers recent use when selecting its protected byte
 * cohort; freshness is not an unconditional pin. A build or cache hit records a
 * use. A long-lived consumer, such as a `ttsc --watch` session reusing its
 * resident check plugins, runs the binary again and again without either, so
 * its entry aged out and could be removed while the session still needed it to
 * respawn a sidecar. The consumer reports each cycle's use here instead, and a
 * recent record stands for it. This improves its recency priority but does not
 * give it ownership of a permanently retained binary. A binary outside the
 * cache, whose directory carries no regular last-use record (including a
 * symlinked marker), is left alone.
 *
 * @param binary The plugin executable being used.
 * @evidence contracts/common.md#principled-implementation An observed non-symlink regular last-use marker (`lstatSync`) selects the cache convention for refresh, rather than authenticating the binary or its producer. Atomic entry replacement avoids modifying an aliased marker inode; sequential checks do not pin the containing pathname.
 * @evidence contracts/common.md#clear-and-simple-design The binary's containing entry is projected directly, with an `lstatSync` regular-file gate and identity-validated timestamp cache before publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The marker is authored cache provenance, not a filename exception for a particular plugin or consumer; symlinked markers are rejected without following links.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains resident-use refresh, symlink rejection, the absent-marker boundary and tolerated refresh failures.
 * @evidence contracts/portability.md#os-neutral-implementation Native dirname/join, bigint `lstatSync` file identity and atomic metadata replacement handle platform paths; locked or missing files remain a tolerated refresh failure.
 * @evidence contracts/performance.md#efficient-algorithms Warm watch cycles within the reuse interval cost one `lstatSync` and zero file reads or writes; only an uncached, externally modified, or due marker reads or replaces the file. No binary byte is read.
 * @evidence contracts/performance.md#reuse-equivalent-work A use inside the interval of `CachePrunePolicy.isUseDue` is served by the recorded one, and a bounded 256-entry metadata-verified cache avoids re-reading unchanged markers on every warm cycle.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Refresh changes recency priority, not reader ownership or a storage bound. In-process marker cache is capped at 256 entries with FIFO eviction; refresh failures are swallowed and this operation retains no worker or handle.
 */
export function touchPluginCacheEntryInUse(binary: string): void {
  const record = path.join(
    path.dirname(binary),
    SourceBuildCacheLayout.CACHE_LAST_USED_FILE,
  );
  try {
    const stat = fs.lstatSync(record, { bigint: true, throwIfNoEntry: false });
    if (stat === undefined || !stat.isFile()) {
      recentTouches.delete(record);
      return;
    }
    const now = Date.now();
    const cached = recentTouches.get(record);
    if (
      cached !== undefined &&
      cached.dev === stat.dev &&
      cached.ino === stat.ino &&
      cached.size === stat.size &&
      cached.mtimeNs === stat.mtimeNs &&
      !CachePrunePolicy.isUseDue(cached.recorded, now)
    )
      return;
    const recorded = SourceBuildCacheLayout.readTimestamp(record);
    if (recorded !== null && !CachePrunePolicy.isUseDue(recorded, now)) {
      rememberTouch(record, {
        dev: stat.dev,
        ino: stat.ino,
        size: stat.size,
        mtimeNs: stat.mtimeNs,
        recorded,
      });
      return;
    }
    SourceBuildCacheLayout.replaceCacheMetadataFile(record, `${now}\n`);
    const refreshed = fs.lstatSync(record, {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (refreshed !== undefined && refreshed.isFile()) {
      rememberTouch(record, {
        dev: refreshed.dev,
        ino: refreshed.ino,
        size: refreshed.size,
        mtimeNs: refreshed.mtimeNs,
        recorded: now,
      });
    } else {
      recentTouches.delete(record);
    }
  } catch {
    // Not a cache entry, or the record cannot be written: the use goes
    // unrecorded, and a removed binary is rebuilt at the next resolution.
  }
}

function rememberTouch(record: string, entry: RecentTouch): void {
  recentTouches.delete(record);
  if (recentTouches.size >= MAX_RECENT_TOUCHES) {
    const oldest = recentTouches.keys().next().value;
    if (oldest !== undefined) recentTouches.delete(oldest);
  }
  recentTouches.set(record, entry);
}
