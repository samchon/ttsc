import fs from "node:fs";
import path from "node:path";

import type { DirectoryWatcher } from "./DirectoryWatcher";
import { WatchPaths } from "./WatchPaths";
import { closeWatchers } from "./closeWatchers";
import { directoryIdentity } from "./directoryIdentity";
import { syncWatchers } from "./syncWatchers";
import type { watchDirectory } from "./watchDirectory";

/**
 * Hear when single places of the filesystem change, wherever they are.
 *
 * Each place is heard through its directory, or the nearest one that exists,
 * without what lies deeper. A directory the topology hears already gets no
 * second watcher; the topology can hand its events over (`hear`). An event
 * counts only when it names the next step to a place, and only the place's own
 * state then decides whether it moved. A place can also stand for whatever a
 * directory holds (`entries`): then every event of that directory counts.
 *
 * @evidence contracts/common.md#principled-implementation An event only asks the question; the filesystem's present state answers it, again after a watch opened, since what happened before announced nothing.
 * @evidence contracts/common.md#clear-and-simple-design The caller says what a place is, whether it moved and what follows; this owner holds the places and their watchers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An event's name alone never reports a place.
 * @evidence contracts/common.md#meaningful-documentation The prose states how a place is heard and what an event decides.
 * @evidence contracts/portability.md#os-neutral-implementation Watches open through the topology's own backend on physical paths, and names are compared folded, which can only admit one event more.
 * @evidence contracts/performance.md#efficient-algorithms An event costs one lookup unless it names a step to a place; then each place is asked once and its distinct ancestors once more.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A place is asked about its present state.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Watchers belong to the present places, and close releases them.
 */
export class PlaceWatch<
  Place extends { readonly entries?: true; readonly path: string },
> {
  /** The directories at and above those the next entries are due in, folded. */
  private readonly above = new Set<string>();
  private closed = false;
  /** The names that lead to a place, folded, by the directory they are due in. */
  private expected = new Map<string, Set<string>>();
  /** Directories whose watch failed since an event last came from them. */
  private readonly failed = new Set<string>();
  private held: readonly Place[] = [];
  /** The directory each watch was opened on. */
  private readonly identities = new Map<string, string | undefined>();
  private opening = false;
  private scheduled: NodeJS.Immediate | undefined;
  /** The next entry due towards each place, folded, and whether it is one. */
  private readonly steps = new Map<string, boolean>();
  private readonly watchers = new Map<string, DirectoryWatcher>();
  /** The present directories in which every name counts. */
  private readonly whole = new Set<string>();

  /** Nothing is watched before the first `settle`. */
  public constructor(private readonly owner: Owner<Place>) {}

  /** The places waited at now. */
  public get places(): readonly Place[] {
    return this.held;
  }

  /** Whether a watch failed and is not open; `settle` opens it again. */
  public get incomplete(): boolean {
    return [...this.failed].some((directory) => !this.watchers.has(directory));
  }

  /** Whether an event still waits to be decided. */
  public get pending(): boolean {
    return this.scheduled !== undefined;
  }

  /**
   * Take other places. The next `settle` compares and watches them.
   *
   * @evidence contracts/common.md#principled-implementation The caller settles once its own state stands, so no place is reported against a half-made one.
   * @evidence contracts/common.md#clear-and-simple-design One assignment.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No former place is kept.
   * @evidence contracts/common.md#meaningful-documentation The summary states what has to follow.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work One assignment.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The former places are released.
   */
  public expect(places: readonly Place[]): void {
    this.held = places;
  }

  /**
   * Report the places that moved, and watch the nearest directory of the
   * others. A directory is looked at again once its watch is open, since what
   * appeared before announced nothing.
   *
   * @evidence contracts/common.md#principled-implementation The loop ends only when no watch was opened and no place came since the places were last asked, so nothing falls between the question and the watch.
   * @evidence contracts/common.md#clear-and-simple-design One loop asks, reports, renews and opens.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A watch opened on a directory another one replaced is closed instead of trusted.
   * @evidence contracts/common.md#meaningful-documentation The summary states why a directory is looked at twice.
   * @evidence contracts/portability.md#os-neutral-implementation The directory's own identity tells a replacement on every platform.
   * @evidence contracts/performance.md#efficient-algorithms One question per place and one per distinct ancestor in each round, and a second round only after a watch opened.
   * @evidence contracts/performance.md#reuse-equivalent-work A watch stays while its directory does.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Watches of directories no place needs are closed.
   */
  public settle(): void {
    let opened = true;
    // One the system refused is not asked for again in this pass.
    const refused = new Set<string>();
    while (opened && !this.closed) {
      opened = false;
      const moved = this.held.filter(this.owner.moved);
      if (moved.length !== 0) {
        const gone = new Set(moved);
        this.held = this.held.filter((place) => !gone.has(place));
        const kept = this.owner.onMoved(moved);
        if (kept.length !== 0) {
          this.held = [...this.held, ...kept];
          // They were not asked yet.
          opened = true;
        }
      }
      const directories = this.nearestDirectories();
      for (const directory of this.failed)
        if (!directories.has(directory)) this.failed.delete(directory);
      for (const directory of refused) directories.delete(directory);
      for (const [directory, identity] of this.identities) {
        const watcher = this.watchers.get(directory);
        if (watcher !== undefined && directoryIdentity(directory) === identity)
          continue;
        this.watchers.delete(directory);
        this.identities.delete(directory);
        watcher?.close();
      }
      this.opening = true;
      try {
        syncWatchers(
          this.watchers,
          directories,
          (directory) => {
            const identity = directoryIdentity(directory);
            const physical = fs.realpathSync.native(directory);
            const watcher = this.owner.openDirectoryWatch(
              physical,
              false,
              (_event, name, gap) => {
                this.failed.delete(directory);
                if (
                  name === null ||
                  gap === true ||
                  this.expects(directory, physical, name)
                )
                  this.schedule();
              },
            );
            this.identities.set(directory, identity);
            opened = true;
            return watcher;
          },
          (directory, error) => {
            if (this.opening) refused.add(directory);
            this.fail(directory, error);
          },
          () => !this.closed,
        );
      } finally {
        this.opening = false;
      }
    }
  }

  /**
   * Take the failure of a directory's watch.
   *
   * One whose directory went away or was replaced says no more than that, and
   * the places are asked again. One whose directory stands is opened again once
   * and reported when that fails too: a backend that ends every watch it opens
   * would otherwise keep this thread busy without a word (samchon/ttsc#2495).
   */
  private fail(directory: string, error: unknown): void {
    const stands =
      WatchPaths.isDirectory(directory) &&
      (this.opening ||
        this.identities.get(directory) === directoryIdentity(directory));
    if (!stands) return this.schedule();
    const again = this.failed.has(directory);
    this.failed.add(directory);
    if (this.opening || again) this.owner.onError(error);
    else this.schedule();
  }

  /**
   * Take an event of a directory the topology hears itself.
   *
   * A directory above a place can be replaced as a whole, which names nothing
   * below it, so its name asks too (samchon/ttsc#2516).
   *
   * @param location The entry it names, or none when the names were lost.
   * @returns Whether the entry is a place.
   * @evidence contracts/common.md#principled-implementation The event only asks the question `settle` answers from the filesystem.
   * @evidence contracts/common.md#clear-and-simple-design One lookup, then the decision the own watchers' events take.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names ask every place.
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result state both cases.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are compared folded, which can only admit one event more.
   * @evidence contracts/performance.md#efficient-algorithms One lookup per event.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A place is asked about its present state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public hear(location?: string): boolean {
    if (this.expected.size === 0) return false;
    const step = location === undefined ? undefined : fold(location);
    if (step === undefined || this.steps.has(step) || this.above.has(step))
      this.schedule();
    return step !== undefined && this.steps.get(step) === true;
  }

  /**
   * Close every watcher and decide nothing further.
   *
   * @evidence contracts/common.md#principled-implementation A later event or question finds the owner closed and changes nothing.
   * @evidence contracts/common.md#clear-and-simple-design One call ends the owner's life.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Later events are ignored by state, not by timing.
   * @evidence contracts/common.md#meaningful-documentation The summary states both effects.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Each backend closes its own handle.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One visit per watcher.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Closing happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Watchers, places and the scheduled decision are released.
   */
  public close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.scheduled !== undefined) clearImmediate(this.scheduled);
    this.scheduled = undefined;
    this.held = [];
    this.expected.clear();
    this.above.clear();
    this.steps.clear();
    this.whole.clear();
    this.failed.clear();
    this.identities.clear();
    closeWatchers([this.watchers]);
  }

  /**
   * The directories to watch, each with the names expected in it: the nearest
   * existing one of every place, unless the topology hears it. The root of a
   * disk is never watched.
   */
  private nearestDirectories(): Map<string, string> {
    const directories = new Map<string, string>();
    this.expected = new Map();
    this.above.clear();
    this.steps.clear();
    this.whole.clear();
    if (this.held.length === 0) return directories;
    const hears = this.owner.hears();
    const exists = new Map<string, boolean>();
    for (const place of this.held) {
      let step = place.path;
      let directory = place.entries === true ? step : path.dirname(step);
      for (;;) {
        let present = exists.get(directory);
        if (present === undefined)
          exists.set(
            directory,
            (present =
              this.owner.stands?.(directory) === true ||
              WatchPaths.isDirectory(directory)),
          );
        if (present || path.dirname(directory) === directory) break;
        step = directory;
        directory = path.dirname(directory);
      }
      if (path.dirname(directory) === directory) continue;
      let names = this.expected.get(directory);
      if (names === undefined) {
        this.expected.set(directory, (names = new Set()));
        if (!hears(directory)) directories.set(directory, directory);
        for (let above = directory; ; above = path.dirname(above)) {
          const key = fold(above);
          if (this.above.has(key)) break;
          this.above.add(key);
        }
      }
      if (step === directory) {
        this.whole.add(directory);
        continue;
      }
      names.add(fold(path.basename(step)));
      const due = fold(step);
      this.steps.set(
        due,
        (step === place.path && place.entries !== true) ||
          this.steps.get(due) === true,
      );
    }
    return directories;
  }

  /** Whether an event names a step to a place, or the watched directory itself. */
  private expects(directory: string, physical: string, name: string): boolean {
    const entry = fold(name.split(/[\\/]/)[0]!);
    return (
      this.whole.has(directory) ||
      this.expected.get(directory)?.has(entry) === true ||
      entry === fold(path.basename(physical))
    );
  }

  private schedule(): void {
    if (this.closed) return;
    this.scheduled ??= setImmediate(() => {
      this.scheduled = undefined;
      this.owner.onDue?.();
      this.settle();
    });
  }
}

/** What the watch needs from the one that knows its places. */
type Owner<Place> = {
  /** Whether a directory's entries reach the topology now, asked per batch. */
  hears: () => (directory: string) => boolean;
  /** Whether a place no longer answers as it did when it was given. */
  moved: (place: Place) => boolean;
  /** Events are decided now, apart from any call of the owner. */
  onDue?: () => void;
  /** A watch failed. */
  onError: (error: unknown) => void;
  /** Places moved; those returned are waited at further. */
  onMoved: (places: readonly Place[]) => readonly Place[];
  openDirectoryWatch: typeof watchDirectory;
  /** Whether a directory is known to stand, without asking the filesystem. */
  stands?: (directory: string) => boolean;
};

/** Fold a name as the loosest filesystem does. */
function fold(name: string): string {
  return name.normalize("NFC").toLowerCase();
}
