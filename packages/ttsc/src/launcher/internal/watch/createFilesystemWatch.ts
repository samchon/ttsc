import fs from "node:fs";

import type { DirectoryWatcher } from "./DirectoryWatcher";
import type { FilesystemWatch } from "./FilesystemWatch";
import { InotifyQueueGauge } from "./InotifyQueueGauge";

/**
 * Create the `fs.watch` of one thread. On Linux every watch of a thread shares
 * one inotify queue, so each one goes through one gauge, which tells all of
 * them when the queue may have dropped events (samchon/ttsc#2232). The gauge
 * begins with the first watch.
 *
 * @param platform The system whose notifications are heard.
 * @param native The system's own watch.
 * @param limit How many events the queue holds; the kernel's setting by
 *   default.
 * @evidence contracts/common.md#principled-implementation The gauge exists where Node discards the kernel's overflow notice; other platforms' `fs.watch` reports its own.
 * @evidence contracts/common.md#clear-and-simple-design One function chooses between the plain call and the gauge.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither `fs.watch` nor its handles are replaced or patched.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the watches of a thread share one gauge.
 * @evidence contracts/portability.md#os-neutral-implementation Linux names the kernel interface libuv uses there, not a guess about the filesystem.
 * @evidence contracts/performance.md#efficient-algorithms One platform check for the thread and one delegated call per watch.
 * @evidence contracts/performance.md#reuse-equivalent-work One gauge serves every watch of the result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The gauge lives with the result and keeps no watch the caller closed.
 */
export function createFilesystemWatch(
  platform: NodeJS.Platform = process.platform,
  native: FilesystemWatch = fs.watch,
  limit?: number,
): FilesystemWatch {
  if (platform !== "linux") return native;
  let gauge: InotifyQueueGauge | undefined;
  return ((
    location: fs.PathLike,
    options: { persistent: true; recursive?: boolean },
    listener: (event: string, filename: string | null) => void,
  ): DirectoryWatcher =>
    (gauge ??= new InotifyQueueGauge(native, limit)).watch(
      location,
      options,
      listener,
    )) as FilesystemWatch;
}
