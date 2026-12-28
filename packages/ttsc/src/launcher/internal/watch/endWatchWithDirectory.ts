import type fs from "node:fs";
import path from "node:path";

import { attemptEach } from "../../../system/process/attemptEach";
import type { DirectoryWatcher } from "./DirectoryWatcher";
import type { FilesystemWatch } from "./FilesystemWatch";
import { ParentWatches } from "./ParentWatches";
import { abortWatch } from "./abortWatch";

/**
 * Let a Windows watch end with an error when its directory is removed or moved
 * away.
 *
 * Node 22 and later tell the removal as a `rename` that carries the watched
 * directory's own full path, and repeat it without end: over 100,000 times a
 * second, until the watch is closed (nodejs/node#61398). Node 20 lets the watch
 * fail. A move is told by the parent directory alone (`ParentWatches`). In each
 * case the watch hears nothing of a directory that takes the place, so it is
 * closed and told as failed once, which every owner answers by looking at the
 * place again.
 *
 * A directory renamed in letter case alone keeps its watch. The listener hears
 * a `rename` with the directory's new name, as other systems tell a watch of
 * its own directory (samchon/ttsc#3689).
 *
 * Every other event names an entry relative to the watched directory. A failure
 * before the caller can subscribe rejects the open itself (#3333).
 *
 * @param native The system's own watch.
 * @evidence contracts/common.md#principled-implementation A handle whose directory left its place can tell nothing more of that place, which is what the end of a watch means to its owner.
 * @evidence contracts/common.md#clear-and-simple-design One end in the one place every Windows watch is opened through, instead of one in each owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The native handle is closed through its own method and is neither patched nor made to emit.
 * @evidence contracts/common.md#meaningful-documentation The prose states what each Node does, where it is reported and what an owner gets instead.
 * @evidence contracts/portability.md#os-neutral-implementation The name is compared with the namespaced path Node itself passes to the system.
 * @evidence contracts/performance.md#efficient-algorithms One path is formed for each watch and one comparison made for each event; the endless events stop at the first.
 * @evidence contracts/performance.md#reuse-equivalent-work The watches of one thread share the watches of their parents.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Setup failure releases every acquired handle. After transfer, the native handle and its share of the parent are released together on failure or close.
 */
export function endWatchWithDirectory(
  native: FilesystemWatch,
): FilesystemWatch {
  const parents = new ParentWatches(native);
  return ((
    location: fs.PathLike,
    options: { persistent: true; recursive?: boolean },
    listener: (event: string, filename: string | null) => void,
  ): DirectoryWatcher => {
    const own = path.win32.toNamespacedPath(String(location));
    const owners: ((error: Error) => void)[] = [];
    let opening = true;
    let failure: Error | undefined;
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      attemptEach([watcher], (handle) => handle.close(), release);
    };
    const end = (
      error: Error = Object.assign(
        new Error(
          `ENOENT: the watched directory was removed or moved: ${location}`,
        ),
        { code: "ENOENT" },
      ),
    ): void => {
      if (closed) return;
      if (opening) {
        failure ??= error;
        return;
      }
      attemptEach(owners, (report) => report(error), close);
    };
    // Opened first, so no move falls between the two.
    const release = parents.follow(String(location), end, (name) => {
      if (!opening && !closed) listener("rename", name);
    });
    let watcher: DirectoryWatcher;
    try {
      watcher = native(location, options, (event, name) => {
        if (closed || failure !== undefined) return;
        if (name === own) end();
        else listener(event, name);
      });
    } catch (error) {
      abortWatch(error, release);
    }
    try {
      watcher.on("error", end);
      if (failure !== undefined) throw failure;
      opening = false;
    } catch (error) {
      abortWatch(error, close);
    }
    return {
      close,
      on: (_event, report) => owners.push(report),
    };
  }) as FilesystemWatch;
}
