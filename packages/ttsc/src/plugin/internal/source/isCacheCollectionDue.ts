import path from "node:path";

import { SourceBuildCacheLayout } from "./SourceBuildCacheLayout";

/**
 * Whether a part of the cache may be collected now, asked of its interval
 * marker alone.
 *
 * Every launch asks this for each part of the cache, and each source plugin of
 * the launch asks it again, while a collection runs once a day. A collector
 * therefore asks before it resolves or creates its root, and resolves the root
 * only when it is going to collect (samchon/ttsc#2424). Reading a marker
 * through an alias costs at most a skipped collection.
 *
 * @param root The part of the cache, in the caller's spelling.
 * @param marker Name of the marker file inside it.
 * @param now The current time in milliseconds since the Unix epoch.
 * @param intervalMs The normal time between two collections.
 * @param force Whether the caller collects regardless of the marker.
 * @returns False only when a marker says that the last collection is recent. A
 *   missing marker, an unreadable one and one from the future are due.
 * @evidence contracts/common.md#principled-implementation The marker is the only state that defers a collection, so it alone answers; deletion still requires the collector's resolved root.
 * @evidence contracts/common.md#clear-and-simple-design One predicate holds the interval rule of all three collectors.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Anything but a readable recent time is due rather than assumed done.
 * @evidence contracts/common.md#meaningful-documentation The prose states who asks, how often, and why the answer precedes the root.
 * @evidence contracts/portability.md#os-neutral-implementation Node path and file reads carry the caller's native spelling.
 * @evidence contracts/performance.md#efficient-algorithms One small file read; only a missing or malformed marker adds one stat.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Another process may collect at any time, so each request reads the marker.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate retains nothing.
 */
export function isCacheCollectionDue(
  root: string,
  marker: string,
  now: number,
  intervalMs: number,
  force: boolean | undefined,
): boolean {
  if (force === true) return true;
  const last = SourceBuildCacheLayout.readTimestamp(path.join(root, marker));
  return last === null || last > now || now - last >= intervalMs;
}
