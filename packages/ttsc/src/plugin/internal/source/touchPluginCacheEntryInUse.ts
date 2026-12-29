import fs from "node:fs";
import path from "node:path";

import { CachePrunePolicy } from "./CachePrunePolicy";
import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";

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
 * cache, whose directory carries no last-use record, is left alone.
 *
 * @param binary The plugin executable being used.
 * @evidence contracts/common.md#principled-implementation An observed regular last-use marker selects the cache convention for refresh, rather than authenticating the binary or its producer. Atomic entry replacement avoids modifying an aliased marker inode; sequential checks do not pin the containing pathname.
 * @evidence contracts/common.md#clear-and-simple-design The binary's containing entry is projected directly, with a marker-presence gate before publication.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The marker is authored cache provenance, not a filename exception for a particular plugin or consumer.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains resident-use refresh, the absent-marker boundary and tolerated refresh failures.
 * @evidence contracts/portability.md#os-neutral-implementation Native dirname/join and metadata replacement handle platform paths; locked or missing files remain a tolerated refresh failure.
 * @evidence contracts/performance.md#efficient-algorithms Containing-path construction, one marker stat and one read of its timestamp serve a use that is recorded already; only a due one replaces the marker. No binary byte is read.
 * @evidence contracts/performance.md#reuse-equivalent-work A use inside the interval of `CachePrunePolicy.isUseDue` is served by the recorded one, as a cache hit's is, so the cycles of a watch write nothing.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Refresh changes recency priority, not reader ownership or a storage bound. The collector owns eviction attempts and retained history; refresh failures are swallowed and atomic writer cleanup is best-effort. This operation retains no worker or handle.
 */
export function touchPluginCacheEntryInUse(binary: string): void {
  const record = path.join(
    path.dirname(binary),
    SourceBuildCacheLayout.CACHE_LAST_USED_FILE,
  );
  try {
    if (!fs.statSync(record).isFile()) return;
    const now = Date.now();
    const recorded = SourceBuildCacheLayout.readTimestamp(record);
    if (recorded !== null && !CachePrunePolicy.isUseDue(recorded, now)) return;
    SourceBuildCacheLayout.replaceCacheMetadataFile(record, `${now}\n`);
  } catch {
    // Not a cache entry, or the record cannot be written: the use goes
    // unrecorded, and a removed binary is rebuilt at the next resolution.
  }
}
