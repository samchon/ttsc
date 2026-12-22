import path from "node:path";

import { PlaceWatch } from "./PlaceWatch";
import { UnresolvedImportPlace } from "./UnresolvedImportPlace";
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
 * is seen when the answer arrives, and so is an import that resolves by now:
 * the run then lists a file the build's Program did not have.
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

  /** The question or decision still in progress, if any. */
  public get pending(): Promise<void> | undefined {
    return (
      this.asking ?? (this.places.pending ? Promise.resolve() : undefined)
    );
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
      this.places.expect(located.places);
      this.answered = true;
      try {
        this.places.settle();
      } finally {
        this.answered = false;
      }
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
