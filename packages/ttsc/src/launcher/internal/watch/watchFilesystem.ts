import fs from "node:fs";

import type { DirectoryWatcher } from "./DirectoryWatcher";
import type { FilesystemWatch } from "./FilesystemWatch";
import { InotifyQueueGauge } from "./InotifyQueueGauge";

/**
 * `fs.watch` for the watch set. On Linux every watch of a thread shares one
 * inotify queue, so each one goes through that thread's gauge, which tells all
 * of them when the queue may have dropped events (samchon/ttsc#2232).
 *
 * Every `fs.watch` of a watching thread has to come through here. One opened
 * past the gauge fills the same queue without being counted.
 *
 * @evidence contracts/common.md#principled-implementation The gauge exists where Node discards the kernel's overflow notice; other platforms' `fs.watch` reports its own.
 * @evidence contracts/common.md#clear-and-simple-design One entry point chooses between the plain call and the thread's gauge.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither `fs.watch` nor its handles are replaced or patched.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the watches of a thread must share this entry.
 * @evidence contracts/portability.md#os-neutral-implementation Linux names the kernel interface libuv uses there, not a guess about the filesystem.
 * @evidence contracts/performance.md#efficient-algorithms One platform check and one delegated call.
 * @evidence contracts/performance.md#reuse-equivalent-work One gauge serves every watch of the thread.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The gauge lives with its thread and keeps no watch the caller closed.
 */
export const watchFilesystem = ((
  location: fs.PathLike,
  options: { persistent: true; recursive?: boolean },
  listener: (event: string, filename: string | null) => void,
): DirectoryWatcher =>
  process.platform === "linux"
    ? (gauge ??= new InotifyQueueGauge()).watch(location, options, listener)
    : fs.watch(location, options, listener)) as FilesystemWatch;

let gauge: InotifyQueueGauge | undefined;
