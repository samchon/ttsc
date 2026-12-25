import { WatchFileSnapshot } from "./WatchFileSnapshot";
import type { WatchInputChange } from "./WatchInputChange";

/**
 * How long a change waited in the system before the watch heard it, in
 * milliseconds, so that it counts toward the wait of its batch
 * (`scheduleWatchBuild`).
 *
 * The `fsevents` binding opens its streams with a latency of 100 ms and holds
 * the first change back for that long. A batch counted from the notification
 * waited twice (samchon/ttsc#2934). Other systems deliver a change at once, and
 * their files are not asked.
 *
 * The time comes from the file, which proves less than a notification does.
 * Everything it cannot prove counts as no wait: a change without a path, a file
 * that is gone, a directory, a time in the future, a time of whole seconds,
 * which a coarse filesystem rounded, and one older than a delivery takes, which
 * another change or a moved clock left.
 *
 * The first `BATCH_MARGIN_MS` never count. A source that hears the first change
 * at once delivers what follows it up to 50 ms later, and a build must not
 * start before that, or files saved together would take two.
 *
 * @param change The change that opens a batch; none for a request without one.
 * @param now The present time, in epoch milliseconds.
 * @param platform The system whose watches told of the change.
 * @evidence contracts/common.md#principled-implementation The later of the modification and change times bounds when the last write ended, so a build that starts by it reads no file sooner after its last write than one counted from a prompt notification.
 * @evidence contracts/common.md#clear-and-simple-design One question about one path keeps the change time out of every message and callback between the watcher and the loop.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A time that proves nothing falls back to the whole wait instead of an estimate.
 * @evidence contracts/common.md#meaningful-documentation The prose names the latency, the times that do not count and why the margin exists.
 * @evidence contracts/portability.md#os-neutral-implementation The platform selects the backend whose latency is known; the file time follows Node's native path resolution.
 * @evidence contracts/performance.md#efficient-algorithms At most one metadata lookup, and none outside macOS.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer depends on the present time.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function watchChangeWaited(
  change: WatchInputChange | undefined,
  now: number = Date.now(),
  platform: NodeJS.Platform = process.platform,
): number {
  if (platform !== "darwin" || change?.path === undefined) return 0;
  const stats = WatchFileSnapshot.stat(change.path);
  if (stats?.isFile() !== true) return 0;
  const changedAt = WatchFileSnapshot.changedAt(stats)!;
  const waited = now - changedAt;
  return changedAt % 1_000 === 0 || waited > LONGEST_DELIVERY_MS
    ? 0
    : Math.max(0, waited - BATCH_MARGIN_MS);
}

/** What the source that hears at once may need beyond its 50 ms. */
const BATCH_MARGIN_MS = 10;

/** Longer than a loaded system takes to deliver a change. */
const LONGEST_DELIVERY_MS = 1_000;
