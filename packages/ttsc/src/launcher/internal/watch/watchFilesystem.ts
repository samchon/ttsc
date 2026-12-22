import { createFilesystemWatch } from "./createFilesystemWatch";

/**
 * `fs.watch` for the watch set of this thread (`createFilesystemWatch`).
 *
 * Every `fs.watch` of a watching thread has to come through here. One opened
 * past it fills the same Linux queue without being counted.
 *
 * @evidence contracts/common.md#principled-implementation One instance per thread counts every event of the thread's queue.
 * @evidence contracts/common.md#clear-and-simple-design The constant names the thread's one instance and decides nothing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither `fs.watch` nor its handles are replaced or patched.
 * @evidence contracts/common.md#meaningful-documentation The prose states why the watches of a thread must share this entry.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The creating function selects the platform's rule.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The constant delegates every call.
 * @evidence contracts/performance.md#reuse-equivalent-work One instance serves every watch of the thread.
 * @evidence contracts/performance.md#bound-retention-and-release-resources It lives with its thread and keeps no watch the caller closed.
 */
export const watchFilesystem = createFilesystemWatch();
