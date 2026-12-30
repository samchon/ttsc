import fs from "node:fs";
import path from "node:path";

import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { CallbackScope } from "../../../system/process/CallbackScope";
import { attemptEach } from "../../../system/process/attemptEach";
import type { DirectoryWatcher } from "./DirectoryWatcher";
import { WatchPaths } from "./WatchPaths";
import { closeWatchers } from "./closeWatchers";
import { directoryIdentity } from "./directoryIdentity";
import { physicalPathOf } from "./physicalPathOf";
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
 * @evidence contracts/common.md#clear-and-simple-design The caller defines the places and how to respond when they move. The reconciler distinguishes setup refusals from the end of each published watch, including errors during a different registration.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An event's name alone never reports a place.
 * @evidence contracts/common.md#meaningful-documentation The prose states how a place is heard and what an event decides.
 * @evidence contracts/portability.md#os-neutral-implementation Watches open through the topology's own backend on physical paths, and names are compared folded, which can only admit one event more.
 * @evidence contracts/performance.md#efficient-algorithms An event costs a bounded number of lookups unless it names a step to a place. Then each place is asked once and its distinct ancestors once more.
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
  /** Directories on a network drive whose event named a place just now. */
  private readonly doubted = new Set<string>();
  /** The directory each watch was opened on, and the path it opened under. */
  private readonly identities = new Map<
    string,
    { identity: string | undefined; physical: string }
  >();
  /**
   * Watched directories an event named themselves. One renamed in letter case
   * alone is the same directory, but a macOS stream goes on asking for the old
   * path and hears nothing below the new one (samchon/ttsc#3689).
   */
  private readonly renamed = new Set<string>();
  private readonly callbacks: CallbackScope;
  private cancelScheduled: (() => void) | undefined;
  /** Possible steps by folded name, with true only at exact places (#3480). */
  private readonly steps = new Map<string, boolean>();
  private readonly watchers = new Map<string, DirectoryWatcher>();
  /** The present directories in which every name counts. */
  private readonly whole = new Set<string>();

  /** Nothing is watched before the first `settle`. */
  public constructor(private readonly owner: Owner<Place>) {
    this.callbacks = new CallbackScope((error) => {
      if (!this.closed) this.owner.onError(error);
    });
  }

  /**
   * A key for possible matches. Equality only asks for another observation.
   *
   * @evidence contracts/common.md#principled-implementation A normalized case variant can identify the watched entry even when the backend reports another spelling.
   * @evidence contracts/common.md#clear-and-simple-design Native and forwarded events use the same candidate comparison.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No operating system determines the case policy.
   * @evidence contracts/common.md#meaningful-documentation The summary excludes inferring identity from this key.
   * @evidence contracts/portability.md#os-neutral-implementation The comparison admits case and normalization variants on all platforms.
   * @evidence contracts/performance.md#efficient-algorithms One normalization and case conversion per supplied name.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The callers index the resulting keys.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the result escapes.
   */
  public static candidateKey(name: string): string {
    return name.normalize("NFC").toLowerCase();
  }

  /** The places waited at now. */
  public get places(): readonly Place[] {
    return this.held;
  }

  /** Whether a watch failed and is not open; `settle` opens it again. */
  public get incomplete(): boolean {
    return [...this.failed].some((directory) => !this.watchers.has(directory));
  }

  /**
   * Ask the places again if a watch failed and is not open, which opens it.
   *
   * @returns Whether one was closed.
   * @evidence contracts/common.md#principled-implementation The next decision compares every place and registers what is missing, as after an event.
   * @evidence contracts/common.md#clear-and-simple-design It joins `incomplete` with the one path that every decision takes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The answer tells what was closed and never that it opened.
   * @evidence contracts/common.md#meaningful-documentation The prose states when it acts and what it answers.
   * @evidence contracts/portability.md#os-neutral-implementation The registry of watches answers on every system.
   * @evidence contracts/performance.md#efficient-algorithms Failed directories are visited, normally none. A decision follows only when one is closed.
   * @evidence contracts/performance.md#reuse-equivalent-work A decision already scheduled serves this question too.
   * @evidence contracts/performance.md#bound-retention-and-release-resources At most one decision waits, and close cancels it.
   */
  public reopen(): boolean {
    if (this.closed || !this.incomplete) return false;
    this.schedule();
    return true;
  }

  /** Whether an event still waits to be decided. */
  public get pending(): boolean {
    return this.cancelScheduled !== undefined;
  }

  /**
   * Ask the places again if the topology no longer hears a directory it heard
   * for them, which opens a watch there. A watch that failed is left to
   * `reopen`.
   *
   * @evidence contracts/common.md#principled-implementation The decision compares every place before and after it opens the watch, so what moved in between is found.
   * @evidence contracts/common.md#clear-and-simple-design It joins the topology's present answer with the one path that every decision takes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The topology is asked about each directory; nothing is assumed from how it changed.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it and what it leaves out.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The topology answers for its own backend.
   * @evidence contracts/performance.md#efficient-algorithms One question per distinct directory, and a decision only after a refusal.
   * @evidence contracts/performance.md#reuse-equivalent-work A decision already scheduled serves this question too.
   * @evidence contracts/performance.md#bound-retention-and-release-resources At most one decision waits, and close cancels it.
   */
  public recheck(): void {
    if (this.closed || this.expected.size === 0) return;
    const hears = this.owner.hears();
    for (const directory of this.expected.keys())
      if (
        !this.watchers.has(directory) &&
        !this.failed.has(directory) &&
        !hears(directory)
      )
        return this.schedule();
  }

  /**
   * Whether an entry can be a place or lie on the way to one.
   *
   * @evidence contracts/common.md#principled-implementation The answer comes from the index that decides whether an event asks the places.
   * @evidence contracts/common.md#clear-and-simple-design The topology can ask before it passes an event over.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A match claims no movement.
   * @evidence contracts/common.md#meaningful-documentation The summary states what a match can be.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are compared folded, which can only admit one entry more.
   * @evidence contracts/performance.md#efficient-algorithms Two lookups.
   * @evidence contracts/performance.md#reuse-equivalent-work Every question shares the index of the present places.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public concerns(location: string): boolean {
    const step = PlaceWatch.candidateKey(location);
    return this.steps.has(step) || this.above.has(step);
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
   * @evidence contracts/performance.md#bound-retention-and-release-resources The former list is released. The caller must settle even an empty list to retire the directory watches and event indexes.
   */
  public expect(places: readonly Place[]): void {
    this.held = places;
  }

  /**
   * Report the places that moved, and watch the nearest directory of the
   * others. A directory is looked at again once its watch is open, since what
   * appeared before announced nothing. Report a failed retirement to the owner
   * without interrupting the remaining registrations (#3481).
   *
   * @evidence contracts/common.md#principled-implementation The loop ends only when no watch was opened and no place came since the places were last asked, so nothing falls between the question and the watch.
   * @evidence contracts/common.md#clear-and-simple-design One loop asks, reports, renews and opens.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A watch opened on a directory another one replaced is closed instead of trusted.
   * @evidence contracts/common.md#meaningful-documentation The summary states why a directory is looked at twice.
   * @evidence contracts/portability.md#os-neutral-implementation The directory's own identity tells a replacement on every platform.
   * @evidence contracts/performance.md#efficient-algorithms Each round checks each place and distinct ancestor, then reconciles the handles. New places and new watches require another round. An empty list needs only cleanup.
   * @evidence contracts/performance.md#reuse-equivalent-work A watch stays while its directory does.
   * @evidence contracts/performance.md#bound-retention-and-release-resources With no places left, discard the queued decision and all indexes. A retired handle leaves the live map before its close. A failed close cannot certify native release.
   */
  public settle(): void {
    this.decide();
  }

  /** Settle, and tell the places that had moved when they were asked first. */
  private decide(): readonly Place[] {
    let first: readonly Place[] | undefined;
    let opened = true;
    let retirements: unknown[] | undefined;
    // One the system refused is not asked for again in this pass.
    const refused = new Set<string>();
    while (opened && !this.closed) {
      opened = false;
      const moved = this.held.filter(this.owner.moved);
      first ??= moved;
      if (moved.length !== 0) {
        const gone = new Set(moved);
        this.held = this.held.filter((place) => !gone.has(place));
        const renewed: Place[] = [];
        const kept = this.owner.onMoved(moved, (place) => renewed.push(place));
        if (this.closed) break;
        if (renewed.length || kept.length)
          this.held = [...this.held, ...renewed, ...kept];
        // A fresh reading of an existing place already answers this round.
        // A new place or a newly opened watch still needs another look.
        if (kept.length) opened = true;
      }
      if (this.held.length === 0) {
        try {
          this.release();
        } catch (error) {
          (retirements ??= []).push(error);
        }
        break;
      }
      const directories = this.nearestDirectories();
      for (const directory of this.failed)
        if (!directories.has(directory)) this.failed.delete(directory);
      for (const directory of refused) directories.delete(directory);
      for (const [directory, { identity, physical }] of this.identities) {
        const watcher = this.watchers.get(directory);
        if (
          watcher !== undefined &&
          directoryIdentity(directory) === identity &&
          (!this.renamed.has(directory) ||
            physicalPathOf(directory) === physical)
        )
          continue;
        this.watchers.delete(directory);
        this.identities.delete(directory);
        try {
          watcher?.close();
        } catch (error) {
          (retirements ??= []).push(error);
        }
      }
      this.renamed.clear();
      try {
        syncWatchers(
          this.watchers,
          directories,
          (directory, _key, current) => {
            const identity = directoryIdentity(directory);
            const physical = nativeRealpath(directory);
            let network = false;
            const watcher = this.owner.openDirectoryWatch(
              physical,
              false,
              (_event, name, gap) => {
                if (!current()) return;
                this.failed.delete(directory);
                if (
                  name !== null &&
                  PlaceWatch.candidateKey(name) ===
                    PlaceWatch.candidateKey(path.basename(physical))
                )
                  this.renamed.add(directory);
                if (name === null || gap === true) {
                  this.schedule();
                  if (network) this.askAgain(directory);
                } else if (this.expects(directory, physical, name)) {
                  if (network) this.doubted.add(directory);
                  this.schedule();
                }
              },
            );
            this.identities.set(directory, { identity, physical });
            // What came before the watch can still be answered as absent.
            network = this.owner.network?.(directory) === true;
            if (network) this.askAgain(directory);
            opened = true;
            return watcher;
          },
          (directory, error, _missing, ended) => {
            if (!ended) refused.add(directory);
            this.fail(directory, error, !ended);
          },
          () => !this.closed,
        );
      } catch (error) {
        // syncWatchers finishes retiring obsolete watches before throwing.
        // Keep setup and limit cleanup failures together inside that owner.
        (retirements ??= []).push(error);
      }
    }
    if (retirements !== undefined)
      attemptEach(retirements, (error) => this.owner.onError(error));
    return first ?? [];
  }

  /**
   * Take the failure of a directory's watch.
   *
   * One whose directory went away or was replaced says no more than that, and
   * the places are asked again. One whose directory stands is opened again once
   * and reported when that fails too: a backend that ends every watch it opens
   * would otherwise keep this thread busy without a word (samchon/ttsc#2495).
   */
  private fail(directory: string, error: unknown, opening: boolean): void {
    const stands =
      WatchPaths.isDirectory(directory) &&
      (opening ||
        this.identities.get(directory)?.identity ===
          directoryIdentity(directory));
    if (!stands) return this.schedule();
    const again = this.failed.has(directory);
    this.failed.add(directory);
    if (opening || again) this.owner.onError(error, "watch");
    else this.schedule();
  }

  /** Ask the places once more when no answer can be old any longer. */
  private askAgain(directory: string): void {
    this.owner.lookAgain?.(directory, () => this.schedule());
  }

  /**
   * Take an event of a directory the topology hears itself.
   *
   * A directory above a place can be replaced as a whole, which names nothing
   * below it, so its name asks too (samchon/ttsc#2516).
   *
   * @param location The entry it names, or none when the names were lost.
   * @param network Whether the entry lies on a network drive. A place that did
   *   not move by the first answer is then asked again.
   * @returns Whether the entry names a place exactly. A folded match asks again
   *   without taking the event from its other owners.
   * @evidence contracts/common.md#principled-implementation The event only asks the question `settle` answers from the filesystem.
   * @evidence contracts/common.md#clear-and-simple-design The same index records possible steps and exact places.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names ask every place.
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result state both cases.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are compared folded, which can only admit one event more.
   * @evidence contracts/performance.md#efficient-algorithms At most three lookups per event.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A place is asked about its present state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public hear(location?: string, network?: boolean): boolean {
    if (this.expected.size === 0) return false;
    if (location === undefined || this.concerns(location)) {
      if (network === true && location !== undefined)
        this.doubted.add(path.dirname(location));
      this.schedule();
    }
    return location !== undefined && this.steps.get(location) === true;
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
    this.callbacks.close();
    this.release();
  }

  /** An empty observation can be followed by another question (#3526). */
  private release(): void {
    this.cancelScheduled?.();
    this.cancelScheduled = undefined;
    this.held = [];
    this.expected.clear();
    this.above.clear();
    this.steps.clear();
    this.whole.clear();
    this.failed.clear();
    this.doubted.clear();
    this.identities.clear();
    this.renamed.clear();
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
          const key = PlaceWatch.candidateKey(above);
          if (this.above.has(key)) break;
          this.above.add(key);
        }
      }
      if (step === directory) {
        this.whole.add(directory);
        continue;
      }
      names.add(PlaceWatch.candidateKey(path.basename(step)));
      const due = PlaceWatch.candidateKey(step);
      if (!this.steps.has(due)) this.steps.set(due, false);
      if (step === place.path && place.entries !== true)
        this.steps.set(step, true);
    }
    return directories;
  }

  /** Whether an event names a step to a place, or the watched directory itself. */
  private expects(directory: string, physical: string, name: string): boolean {
    // A backslash can be part of one POSIX name. Also accept deeper events
    // from a backend that separates their components either way (#3480).
    const names = this.expected.get(directory);
    const entry = PlaceWatch.candidateKey(name);
    const first = entry.split(/[\\/]/, 1)[0]!;
    const own = PlaceWatch.candidateKey(path.basename(physical));
    return (
      this.whole.has(directory) ||
      names?.has(entry) === true ||
      entry === own ||
      (first !== entry && (names?.has(first) === true || first === own))
    );
  }

  private schedule(): void {
    if (this.closed || this.cancelScheduled !== undefined) return;
    this.cancelScheduled = this.callbacks.soon("place watch", () => {
      this.cancelScheduled = undefined;
      const doubted = [...this.doubted];
      this.doubted.clear();
      let moved: readonly Place[] = [];
      try {
        this.owner.onDue?.();
        moved = this.decide();
      } catch (error) {
        // Nothing above this turn catches it, and the watch has to go on.
        if (!this.closed) this.owner.onError(error);
      }
      // One that left can be a replacement the system does not show yet.
      if (doubted.length !== 0 && !moved.some((place) => stands(place.path)))
        for (const directory of doubted) this.askAgain(directory);
    });
  }
}

/** Whether anything stands at a path, even a link that leads nowhere. */
function stands(location: string): boolean {
  try {
    return fs.lstatSync(location, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

/** What the watch needs from the one that knows its places. */
type Owner<Place> = {
  /** Whether a directory's entries reach the topology now, asked per batch. */
  hears: () => (directory: string) => boolean;
  /** Whether a place no longer answers as it did when it was given. */
  moved: (place: Place) => boolean;
  /**
   * Whether the system can answer for a directory from what a server said some
   * seconds ago; never by default (samchon/ttsc#3802).
   */
  network?: (directory: string) => boolean;
  /** Look once more after that time. Only a network directory needs it. */
  lookAgain?: (directory: string, look: () => void) => void;
  /** Events are decided now, apart from any call of the owner. */
  onDue?: () => void;
  /** Something failed. The cause is given where only a watch is missing. */
  onError: (error: unknown, cause?: "watch") => void;
  /**
   * Renew a moved place at its freshly observed state (#3561). Return any
   * places whose state must still be checked before waiting.
   */
  onMoved: (
    places: readonly Place[],
    renew: (place: Place) => void,
  ) => readonly Place[];
  openDirectoryWatch: typeof watchDirectory;
  /** Whether a directory is known to stand, without asking the filesystem. */
  stands?: (directory: string) => boolean;
};
