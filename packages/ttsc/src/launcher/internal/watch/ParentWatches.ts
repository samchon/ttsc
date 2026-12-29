import path from "node:path";

import { attemptEach } from "../../../system/process/attemptEach";
import type { DirectoryWatcher } from "./DirectoryWatcher";
import type { FilesystemWatch } from "./FilesystemWatch";
import { abortWatch } from "./abortWatch";
import { directoryIdentity } from "./directoryIdentity";

/**
 * Tells the owner of a Windows watch when its directory left its place.
 *
 * Windows tells a watch nothing when its own directory is moved away. The watch
 * stays with the moved directory, so nothing in the one that takes the place is
 * heard (samchon/ttsc#2996). The parent directory names both, so it is watched
 * too, once for all the watches in it. Nothing above the parent can move
 * meanwhile: Windows refuses to rename a directory while a handle is open below
 * it.
 *
 * A directory renamed in letter case alone stays in its place. Its watch goes
 * on and is told the new name, which no other watch may hear
 * (samchon/ttsc#3689).
 *
 * A parent the system refuses to open is passed over, since the watch below it
 * still hears every edit. An opened parent that fails during subscription
 * rejects setup before any child can rely on it (#3333).
 *
 * @evidence contracts/common.md#principled-implementation The parent's event only asks; the identity of the directory that stands in the place decides.
 * @evidence contracts/common.md#clear-and-simple-design One owner of the parents serves every kind of watch, instead of a second watch in each.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is polled, and a name alone never ends a watch.
 * @evidence contracts/common.md#meaningful-documentation The prose states what Windows leaves untold, why one level is enough and what a refusal means.
 * @evidence contracts/portability.md#os-neutral-implementation Windows path functions take the parent, and names are compared folded, which can only ask once more.
 * @evidence contracts/performance.md#efficient-algorithms One identity is read for each watch opened. An edit that writes in place asks nothing, and an entry that comes or goes costs the parent one lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work The watches of one parent share its watch only after error subscription succeeds.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A parent is closed with the last watch in it.
 */
export class ParentWatches {
  /** The open watch of each parent, by its path. */
  private readonly parents = new Map<string, Parent>();

  /** @param native The system's own watch. */
  public constructor(private readonly native: FilesystemWatch) {}

  /**
   * Hear when the directory a watch is about to open on leaves its place.
   *
   * @param location What the watch opens on. The system watches a file through
   *   the directory that holds it.
   * @param leave Told when another directory, or none, stands in the place, and
   *   with the parent's failure when its watch fails.
   * @param respelled Told the name when the parent names a watched directory,
   *   which stands, in another letter case. A watched file has none to tell.
   * @returns Ends the subscription.
   * @evidence contracts/common.md#principled-implementation The identity is read before the parent opens, so a replacement in between is told at the next event instead of being missed.
   * @evidence contracts/common.md#clear-and-simple-design One call subscribes and its result ends it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A parent that fails later ends the watches that relied on it instead of being forgotten.
   * @evidence contracts/common.md#meaningful-documentation The parameters state the case of a file and both reasons to be told.
   * @evidence contracts/portability.md#os-neutral-implementation The root of a disk or a share has no parent and cannot be moved.
   * @evidence contracts/performance.md#efficient-algorithms One stat for a directory and two for a file.
   * @evidence contracts/performance.md#reuse-equivalent-work A parent that is watched already gains one entry.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The result releases the entry, and the last one closes the parent.
   */
  public follow(
    location: string,
    leave: Child["leave"],
    respelled?: (name: string) => void,
  ): () => void {
    let directory = location;
    let identity = directoryIdentity(directory);
    if (identity === undefined) {
      directory = path.win32.dirname(location);
      identity = directoryIdentity(directory);
    }
    const place = path.win32.dirname(directory);
    if (identity === undefined || place === directory) return () => undefined;
    const parent = this.parents.get(place) ?? this.open(place);
    if (parent === undefined) return () => undefined;
    const name = path.win32.basename(directory).toLowerCase();
    const child: Child = {
      directory,
      identity,
      leave,
      respelled: directory === location ? respelled : undefined,
    };
    const named = parent.children.get(name) ?? new Set<Child>();
    parent.children.set(name, named.add(child));
    return () => {
      named.delete(child);
      if (named.size === 0 && parent.children.get(name) === named)
        parent.children.delete(name);
      if (parent.children.size === 0) this.retire(place, parent);
    };
  }

  /** Watch a parent, or answer undefined where the system refuses it. */
  private open(place: string): Parent | undefined {
    const own = path.win32.toNamespacedPath(place);
    const children: Parent["children"] = new Map();
    const all = (): Child[] =>
      [...children.values()].flatMap((named) => [...named]);
    let parent: Parent | undefined;
    let failure: Error | undefined;
    const end = (error?: Error): void => {
      const active = parent;
      if (active === undefined) {
        failure ??=
          error ??
          Object.assign(new Error(`ENOENT: watch parent removed: ${place}`), {
            code: "ENOENT",
          });
        return;
      }
      if (this.parents.get(place) !== active) return;
      attemptEach(
        all(),
        (child) => child.leave(error),
        () => this.retire(place, active),
      );
    };
    let watcher: DirectoryWatcher;
    try {
      watcher = this.native(place, { persistent: true }, (event, name) => {
        // The parent itself was removed, which is repeated without end.
        if (name === own) return end();
        if (parent === undefined || this.parents.get(place) !== parent) return;
        // The entry stands, and only what it holds changed.
        if (name !== null && event === "change") return;
        const asked =
          name === null ? all() : [...(children.get(name.toLowerCase()) ?? [])];
        attemptEach(asked, (child) => {
          if (directoryIdentity(child.directory) !== child.identity)
            child.leave();
          else if (
            name !== null &&
            name !== path.win32.basename(child.directory)
          )
            child.respelled?.(name);
        });
      });
    } catch {
      return undefined;
    }
    try {
      watcher.on("error", end);
      if (failure !== undefined) throw failure;
    } catch (error) {
      abortWatch(error, () => watcher.close());
    }
    parent = { children, watcher };
    this.parents.set(place, parent);
    return parent;
  }

  /** Close a parent once. */
  private retire(place: string, parent: Parent): void {
    if (this.parents.get(place) !== parent) return;
    this.parents.delete(place);
    parent.watcher.close();
  }
}

/** One watch that has to hear of its directory's place. */
type Child = {
  directory: string;
  identity: string;
  leave: (error?: Error) => void;
  respelled?: (name: string) => void;
};

/** A watched parent and the watches in it, by their directory's folded name. */
type Parent = {
  children: Map<string, Set<Child>>;
  watcher: DirectoryWatcher;
};
