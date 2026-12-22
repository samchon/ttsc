import fs from "node:fs";
import path from "node:path";

import type { DirectoryWatcher } from "./DirectoryWatcher";
import { UnresolvedImportPlace } from "./UnresolvedImportPlace";
import { WatchPaths } from "./WatchPaths";
import { directoryIdentity } from "./directoryIdentity";
import type { locateUnresolvedImports } from "./locateUnresolvedImports";
import { syncWatchers } from "./syncWatchers";
import type { watchDirectory } from "./watchDirectory";

/**
 * Watch the places where an import a build could not resolve would appear.
 *
 * No Program member stands there, so the topology's own watchers need not reach
 * them: a source, an alias target or a package outside the project, or a
 * directory inside it that holds nothing yet (samchon/ttsc#2231). Every build
 * reports which imports stayed unresolved (`follow`). When they differ from the
 * last ones, the compiler is asked once, in the background, where it looked.
 *
 * Each place is heard through its directory, or the nearest one that exists,
 * without what lies deeper. A directory the topology hears already is left to
 * it. An event counts only when it names the next step to a place, and it
 * requests a build only when a place then answers otherwise. The watchers close
 * once the imports resolve or are removed.
 *
 * The answer comes after the build's own reads. A place that moved in between
 * is seen when the answer arrives, and so is an import that resolves by now:
 * the run then lists a file the build's Program did not have.
 *
 * @evidence contracts/common.md#principled-implementation Places come from the compiler's own resolution, their state from the filesystem, and the interval between a build and its answer is compared instead of assumed quiet.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds the unresolved imports, their places and their watchers; the topology only reports builds and supplies what it hears.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a diagnostic's text nor an event's name decides a build.
 * @evidence contracts/common.md#meaningful-documentation The prose states whose watchers these are, when the compiler is asked, what requests a build and what the late answer can miss.
 * @evidence contracts/portability.md#os-neutral-implementation Watches open through the topology's own backend on physical paths, and names are compared folded, which can only admit one event more.
 * @evidence contracts/performance.md#efficient-algorithms An event costs one lookup unless it names a step to a place; then each place costs one stat and its distinct ancestors one more.
 * @evidence contracts/performance.md#reuse-equivalent-work Builds that leave the same imports unresolved share one question to the compiler.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Places and watchers belong to the present unresolved imports, and close releases them.
 */
export class UnresolvedImportWatch {
  private readonly announced = new Set<string>();
  private asking: Promise<void> | undefined;
  private closed = false;
  /** The names that lead to a place, folded, by the directory they are due in. */
  private expected = new Map<string, Set<string>>();
  private readonly identities = new WeakMap<
    DirectoryWatcher,
    string | undefined
  >();
  private imports = "";
  private opening = false;
  private places: readonly UnresolvedImportPlace[] = [];
  private scheduled: NodeJS.Immediate | undefined;
  /** Whether the places have to be asked for again. */
  private stale = false;
  private readonly watchers = new Map<string, DirectoryWatcher>();

  /** Nothing is asked or watched before the first `follow`. */
  public constructor(private readonly topology: UnresolvedImportWatch.Owner) {}

  /**
   * Take what the last build left unresolved.
   *
   * @param imports Equal texts stand for equal imports; empty for none.
   * @evidence contracts/common.md#principled-implementation Different imports, or a place that moved since the last answer, ask the compiler again; equal ones only have their nearest directories compared.
   * @evidence contracts/common.md#clear-and-simple-design One call per completed build carries every transition.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Places of other imports are never kept as an answer for these.
   * @evidence contracts/common.md#meaningful-documentation The parameter states equality and emptiness.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The text is compared as given.
   * @evidence contracts/performance.md#efficient-algorithms One comparison, then the work the class states.
   * @evidence contracts/performance.md#reuse-equivalent-work Equal imports keep their places.
   * @evidence contracts/performance.md#bound-retention-and-release-resources No unresolved import leaves no place and no watcher.
   */
  public follow(imports: string): void {
    if (this.closed) return;
    if (imports !== this.imports) {
      this.imports = imports;
      this.announced.clear();
      this.places = [];
      this.stale = imports !== "";
    }
    if (this.stale) this.asking ??= this.ask();
    else this.settle(false);
  }

  /**
   * The question or decision still in progress, if any.
   *
   * @evidence contracts/common.md#principled-implementation Both the running question and the decision an event scheduled count.
   * @evidence contracts/common.md#clear-and-simple-design One getter serves the topology's idle barrier.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Quiet time stands for nothing.
   * @evidence contracts/common.md#meaningful-documentation The summary states what undefined means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No native operation runs.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Two fields are read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The present state is read.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept for the caller.
   */
  public get pending(): Promise<void> | undefined {
    return (
      this.asking ??
      (this.scheduled === undefined ? undefined : Promise.resolve())
    );
  }

  /**
   * Close every watcher and take no further answer.
   *
   * @evidence contracts/common.md#principled-implementation A question still running finds the owner closed and changes nothing.
   * @evidence contracts/common.md#clear-and-simple-design One call ends the owner's life.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Later events are ignored by state, not by timing.
   * @evidence contracts/common.md#meaningful-documentation The summary states both effects.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Each backend closes its own handle.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One visit per watcher.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Closing happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Watchers, places and the scheduled decision are released.
   */
  public close(): void {
    this.closed = true;
    if (this.scheduled !== undefined) clearImmediate(this.scheduled);
    this.scheduled = undefined;
    this.places = [];
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  /** Ask where the present imports were looked for, until the answer is theirs. */
  private async ask(): Promise<void> {
    await Promise.resolve();
    while (!this.closed && this.stale) {
      const imports = this.imports;
      this.stale = false;
      let located: ReturnType<typeof locateUnresolvedImports>;
      try {
        located = await this.topology.locate();
      } catch (error) {
        if (this.closed) break;
        if (this.stale || this.imports !== imports) continue;
        // The next build's report asks again.
        this.stale = true;
        this.topology.onError(error);
        break;
      }
      if (this.closed) break;
      if (this.stale || this.imports !== imports) continue;
      this.places = located.places;
      this.settle(true);
      const hears = this.topology.hears();
      const unseen = located.files.find(
        (file) =>
          !this.topology.holds(file) && hears(path.dirname(file)) === false,
      );
      if (unseen !== undefined) this.announce(unseen, unseen, true);
      break;
    }
    this.asking = undefined;
  }

  /**
   * Announce the places that moved, and watch the nearest directory of the
   * others. A directory is looked at again once its watch is open, since what
   * appeared before announced nothing.
   *
   * @param answered Whether the compiler just named the places. One that moved
   *   already is then announced once for the same imports, so that a place the
   *   compiler makes nothing of cannot rebuild for ever.
   */
  private settle(answered: boolean): void {
    let opened = true;
    while (opened && !this.closed) {
      opened = false;
      const moved = this.places.filter(UnresolvedImportPlace.moved);
      if (moved.length !== 0) {
        this.places = this.places.filter((place) => !moved.includes(place));
        const [first] = moved;
        this.announce(
          moved.map((place) => place.path).join("\0"),
          moved.length === 1 && first!.kind !== "directory"
            ? first!.path
            : undefined,
          answered,
        );
      }
      const directories = this.nearestDirectories();
      for (const [directory, watcher] of this.watchers)
        if (directoryIdentity(directory) !== this.identities.get(watcher)) {
          watcher.close();
          this.watchers.delete(directory);
        }
      this.opening = true;
      try {
        syncWatchers(
          this.watchers,
          directories,
          (directory) => {
            const identity = directoryIdentity(directory);
            const physical = fs.realpathSync.native(directory);
            const watcher = this.topology.openDirectoryWatch(
              physical,
              false,
              (_event, name, gap) => {
                if (
                  name === null ||
                  gap === true ||
                  this.expects(directory, physical, name)
                )
                  this.schedule();
              },
            );
            this.identities.set(watcher, identity);
            opened = true;
            return watcher;
          },
          (directory, error) => {
            // A directory that went away has no watch; another one is nearer
            // now.
            if (this.opening && WatchPaths.isDirectory(directory))
              this.topology.onError(error);
            else this.schedule();
          },
          () => !this.closed,
        );
      } finally {
        this.opening = false;
      }
    }
  }

  /**
   * The directories to watch, each with the names expected in it: the nearest
   * existing one of every place, unless the topology hears it. The root of a
   * disk is never watched.
   */
  private nearestDirectories(): Map<string, string> {
    const directories = new Map<string, string>();
    this.expected = new Map();
    if (this.places.length === 0) return directories;
    const hears = this.topology.hears();
    const exists = new Map<string, boolean>();
    for (const place of this.places) {
      let step = place.path;
      let directory = path.dirname(step);
      for (;;) {
        let present = exists.get(directory);
        if (present === undefined)
          exists.set(directory, (present = WatchPaths.isDirectory(directory)));
        if (present || path.dirname(directory) === directory) break;
        step = directory;
        directory = path.dirname(directory);
      }
      if (path.dirname(directory) === directory) continue;
      let names = this.expected.get(directory);
      if (names === undefined) {
        this.expected.set(directory, (names = new Set()));
        if (!hears(directory)) directories.set(directory, directory);
      }
      names.add(fold(path.basename(step)));
    }
    return directories;
  }

  /** Whether an event names a step to a place, or the watched directory itself. */
  private expects(directory: string, physical: string, name: string): boolean {
    const entry = fold(name.split(/[\\/]/)[0]!);
    return (
      this.expected.get(directory)?.has(entry) === true ||
      entry === fold(path.basename(physical))
    );
  }

  private schedule(): void {
    if (this.closed) return;
    this.scheduled ??= setImmediate(() => {
      this.scheduled = undefined;
      this.settle(false);
    });
  }

  /** Request a build, whose report then asks for the places again. */
  private announce(
    subject: string,
    location: string | undefined,
    once: boolean,
  ): void {
    if (once && this.announced.has(subject)) return;
    if (once) this.announced.add(subject);
    this.stale = true;
    this.topology.onAppear(location);
  }
}

export namespace UnresolvedImportWatch {
  /**
   * What the watch uses of the topology that owns it.
   *
   * @evidence contracts/common.md#principled-implementation Each member is the topology's own answer: its project, its watchers, its members and its callbacks.
   * @evidence contracts/common.md#clear-and-simple-design Six members separate this watch from the topology's state.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every member runs the topology's production operation.
   * @evidence contracts/common.md#meaningful-documentation Each member states what it answers.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The signatures execute nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The signatures choose no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The signatures grant no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signatures acquire nothing.
   */
  export interface Owner {
    /** Whether a directory's entries reach the topology now, asked per batch. */
    hears: () => (directory: string) => boolean;
    /** Whether a file is a member of the watched Program. */
    holds: (file: string) => boolean;
    /** Ask the compiler where it looked for the imports it cannot resolve. */
    locate: () => Promise<ReturnType<typeof locateUnresolvedImports>>;
    /** A place moved, or several did when no single file stands for them. */
    onAppear: (location: string | undefined) => void;
    /** The compiler or a watch failed. */
    onError: (error: unknown) => void;
    openDirectoryWatch: typeof watchDirectory;
  }
}

/** Fold a name as the loosest filesystem does. */
function fold(name: string): string {
  return name.normalize("NFC").toLowerCase();
}
