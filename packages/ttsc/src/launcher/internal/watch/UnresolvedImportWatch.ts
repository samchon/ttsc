import path from "node:path";

import { isOutsideRelativePath } from "../../../compiler/internal/isOutsideRelativePath";
import { PlaceWatch } from "./PlaceWatch";
import { UnresolvedImportPlace } from "./UnresolvedImportPlace";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import type { locateUnresolvedImports } from "./locateUnresolvedImports";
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
 * A build is requested only when a place answers otherwise than the compiler
 * found it. The watchers close once the imports resolve or are removed.
 *
 * The answer comes after the build's own reads. A place that moved in between
 * is seen when the answer arrives, and so is an import that resolves otherwise
 * by now: the answer then lists a file the build's Program did not have, or one
 * the build found and that is gone.
 *
 * The topology hands over what it hears itself (`hear`). A place can move
 * without the membership the topology asks about, as when a JavaScript file
 * without declarations appears or goes. A directory that appears is left to the
 * topology, which looks at what it holds. When that moves no member, the
 * directory decides after all (`settleArrivals`).
 *
 * @evidence contracts/common.md#principled-implementation Places come from the compiler's own resolution, their state from the filesystem, and the interval between a build and its answer is compared instead of assumed quiet.
 * @evidence contracts/common.md#clear-and-simple-design This owner holds the unresolved imports and the question to the compiler; `PlaceWatch` hears their places, and the topology only reports builds.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a diagnostic's text nor an event's name decides a build.
 * @evidence contracts/common.md#meaningful-documentation The prose states when the compiler is asked, what requests a build and what the late answer can miss.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation `PlaceWatch` and the listing own every native path.
 * @evidence contracts/performance.md#efficient-algorithms One question to the compiler per set of unresolved imports, and one lookup per file it lists.
 * @evidence contracts/performance.md#reuse-equivalent-work Builds that leave the same imports unresolved share one question to the compiler.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Places and watchers belong to the present unresolved imports, and close releases them.
 */
export class UnresolvedImportWatch {
  private readonly announced = new Set<string>();
  /** Whether the compiler just named the places being settled. */
  private answered = false;
  private asking: Promise<void> | undefined;
  private closed = false;
  private imports = "";
  private readonly places: PlaceWatch<UnresolvedImportPlace>;
  /** Whether the places have to be asked for again. */
  private stale = false;

  /** Nothing is asked or watched before the first `follow`. */
  public constructor(private readonly topology: Owner) {
    this.places = new PlaceWatch({
      hears: topology.hears,
      moved: UnresolvedImportPlace.moved,
      onError: topology.onError,
      onMoved: (moved) => {
        const [first] = moved;
        // One that moved already is announced once for the same imports, so
        // that a place the compiler makes nothing of cannot rebuild for ever.
        this.announce(
          moved.map((place) => place.path).join("\0"),
          moved.length === 1 && first!.kind !== "directory"
            ? first!.path
            : undefined,
          this.answered,
        );
        return [];
      },
      openDirectoryWatch: topology.openDirectoryWatch,
    });
  }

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
      this.places.expect([]);
      this.stale = imports !== "";
    }
    if (this.stale) this.asking ??= this.ask();
    else this.places.settle();
  }

  /**
   * Take an event of a directory the topology hears itself.
   *
   * @param location The entry it names, or none when the names were lost.
   * @returns Whether the entry is a file waited for, one an import ended at or
   *   a manifest it read. Its own state then decides whether a build starts,
   *   and nothing else has to be asked about it.
   * @evidence contracts/common.md#principled-implementation The event only asks the question the place's present state answers.
   * @evidence contracts/common.md#clear-and-simple-design `PlaceWatch` decides as for its own watchers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names ask the places the topology's own search passes over; that search names the files that appeared.
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result state both cases.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions compare the two locations.
   * @evidence contracts/performance.md#efficient-algorithms One comparison per place, and none while no import is unresolved.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A place is asked about its present state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public hear(location?: string): boolean {
    if (location === undefined) {
      if (
        this.places.places.some(
          (place) =>
            (place.kind === "found" || place.kind === "manifest") &&
            UnresolvedImportPlace.moved(place),
        )
      )
        this.places.hear();
      return false;
    }
    let named = false;
    let asked = false;
    for (const { kind, path: place } of this.places.places) {
      if (kind === "directory") continue;
      const below = path.relative(location, place);
      if (below === "") named = true;
      // What a directory above it took along names nothing below that.
      else if (kind === "file" || isOutsideRelativePath(below)) continue;
      asked = true;
    }
    if (asked) this.places.hear(location);
    return named;
  }

  /**
   * Take what the topology's question about the members left open: a directory
   * waited for that arrived with something the compiler reads, but with no
   * member. A package without declarations is one (samchon/ttsc#2906).
   *
   * @param covered Whether the members, or a movement of them announced
   *   already, tell of what a directory holds.
   * @evidence contracts/common.md#principled-implementation The compiler looked for the directory, so its arrival can resolve the import whether or not a member comes with it.
   * @evidence contracts/common.md#clear-and-simple-design The topology asks about the members first; what they do not tell is decided here, as for every other place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An arrival the members told of is not announced a second time.
   * @evidence contracts/common.md#meaningful-documentation The prose states which directory is meant and gives the case.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller compares the paths.
   * @evidence contracts/performance.md#efficient-algorithms One stat per directory waited for, and none while no import is unresolved.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A place is asked about its present state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public settleArrivals(covered: (directory: string) => boolean): void {
    if (
      this.places.places.some(
        (place) =>
          place.kind === "directory" &&
          UnresolvedImportPlace.moved(place) &&
          !covered(place.path),
      )
    )
      this.places.hear();
  }

  /** The question or decision still in progress, if any. */
  public get pending(): Promise<void> | undefined {
    return this.asking ?? (this.places.pending ? Promise.resolve() : undefined);
  }

  /**
   * Close every watcher and take no further answer.
   *
   * @evidence contracts/common.md#principled-implementation A question still running finds the owner closed and changes nothing.
   * @evidence contracts/common.md#clear-and-simple-design One call ends the owner's life.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Later answers are ignored by state, not by timing.
   * @evidence contracts/common.md#meaningful-documentation The summary states both effects.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Each backend closes its own handle.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One visit per watcher.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Closing happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Watchers, places and the scheduled decision are released.
   */
  public close(): void {
    this.closed = true;
    this.places.close();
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
      this.places.expect(
        located.places.filter(
          // The topology follows its own members.
          ({ kind, path: file }) =>
            kind !== "found" || !this.topology.holds(file),
        ),
      );
      this.answered = true;
      try {
        this.places.settle();
      } finally {
        this.answered = false;
      }
      const hears = this.topology.hears();
      const unseen = located.files.find(
        (file) =>
          !this.topology.holds(file) &&
          (hears(path.dirname(file)) === false ||
            WatchFileSnapshot.stat(file) === undefined),
      );
      if (unseen !== undefined) this.announce(unseen, unseen, true);
      break;
    }
    this.asking = undefined;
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

/** What the watch uses of the topology that owns it. */
type Owner = {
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
};
