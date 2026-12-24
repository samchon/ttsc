import type fs from "node:fs";
import path from "node:path";

import type { DirectoryWatcher } from "./DirectoryWatcher";
import type { FilesystemWatch } from "./FilesystemWatch";

/**
 * Let a Windows watch end with an error when its directory is removed.
 *
 * Node tells the removal as a `rename` that carries the watched directory's own
 * full path, and repeats it without end: about 50,000 times a second, until the
 * watch is closed (nodejs/node#61398). The watch hears nothing else from then
 * on, also when a directory of that name returns. So the first such event
 * closes the watch and is told as its failure, which every owner answers by
 * looking at the place again.
 *
 * Every other event names an entry relative to the watched directory.
 *
 * @param native The system's own watch.
 * @evidence contracts/common.md#principled-implementation A handle whose directory is gone can tell nothing more, which is what the end of a watch means to its owner.
 * @evidence contracts/common.md#clear-and-simple-design One comparison in the one place every Windows watch is opened through, instead of one in each owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The native handle is closed through its own method and is neither patched nor made to emit.
 * @evidence contracts/common.md#meaningful-documentation The prose states what Node does, where it is reported and what an owner gets instead.
 * @evidence contracts/portability.md#os-neutral-implementation The name is compared with the namespaced path Node itself passes to the system.
 * @evidence contracts/performance.md#efficient-algorithms One path is formed for each watch and one comparison made for each event; the endless events stop at the first.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each watch has its own directory and owner.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The native handle is released as soon as its directory is gone, and a second close is harmless.
 */
export function endWatchWithDirectory(
  native: FilesystemWatch,
): FilesystemWatch {
  return ((
    location: fs.PathLike,
    options: { persistent: true; recursive?: boolean },
    listener: (event: string, filename: string | null) => void,
  ): DirectoryWatcher => {
    const own = path.win32.toNamespacedPath(String(location));
    const owners: ((error: Error) => void)[] = [];
    let ended = false;
    const watcher = native(location, options, (event, name) => {
      if (ended) return;
      if (name !== own) return listener(event, name);
      ended = true;
      watcher.close();
      const error = Object.assign(
        new Error(`ENOENT: the watched directory was removed: ${location}`),
        { code: "ENOENT" },
      );
      for (const report of owners) report(error);
    });
    return {
      close: () => watcher.close(),
      on: (event, report) => {
        owners.push(report);
        return watcher.on(event, report);
      },
    };
  }) as FilesystemWatch;
}
