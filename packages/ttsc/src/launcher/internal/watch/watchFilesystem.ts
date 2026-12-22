import { createFilesystemWatch } from "./createFilesystemWatch";

/**
 * `fs.watch` for the watch set of this thread (`createFilesystemWatch`).
 *
 * Every `fs.watch` of a watching thread has to come through here. One opened
 * past it fills the same Linux queue without being counted.
 */
export const watchFilesystem = createFilesystemWatch();
