import fs from "node:fs";
import path from "node:path";

import { PlaceWatch } from "./PlaceWatch";
import { UnresolvedImportPlace } from "./UnresolvedImportPlace";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { addPassedLinks } from "./addPassedLinks";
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
 * An empty directory resolves nothing and starts no build. It is waited in
 * until it holds something the compiler may read, and so is each directory in
 * it. A link on the way to a place is a place too, since where it leads can
 * change while nothing moves there (samchon/ttsc#2906).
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
  private named: NamedPlaces | undefined;
  private readonly places: PlaceWatch<Place>;
  /** Whether the places have to be asked for again. */
  private stale = false;

  /** Nothing is asked or watched before the first `follow`. */
  public constructor(private readonly topology: Owner) {
    this.places = new PlaceWatch({
      hears: topology.hears,
      moved: (place) => this.moved(place),
      onError: topology.onError,
      onMoved: (moved) => {
        const told: Place[] = [];
        const known = this.directories();
        const kept: Place[] = [];
        for (const place of moved) {
          const inside =
            place.kind === "directory"
              ? topology.inspect(place.path)
              : undefined;
          if (inside === undefined || inside.holds) {
            told.push(place);
            continue;
          }
          for (const directory of [place.path, ...inside.directories]) {
            if (known.has(directory)) continue;
            known.add(directory);
            kept.push({ entries: true, kind: "directory", path: directory });
          }
        }
        // One that moved already is announced once for the same imports, so
        // that a place the compiler makes nothing of cannot rebuild for ever.
        if (told.length !== 0) this.announce(told, this.answered);
        return kept;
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
   * @returns Whether the entry exactly names a file or manifest waited for
   *   and the topology has no member there. Only then can this watch take
   *   sole responsibility for the event (#3480).
   * @evidence contracts/common.md#principled-implementation The event only asks the question the place's present state answers.
   * @evidence contracts/common.md#clear-and-simple-design `PlaceWatch` decides as for its own watchers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names ask the places the topology's own search passes over; that search names the files that appeared.
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result state both cases.
   * @evidence contracts/portability.md#os-neutral-implementation A folded spelling prompts a check. The topology's own member lookup and exact spelling decide exclusive delivery.
   * @evidence contracts/performance.md#efficient-algorithms An event costs a bounded number of lookups however many places wait. Indexing visits each place and its new ancestors once.
   * @evidence contracts/performance.md#reuse-equivalent-work Every event shares one index until the places are replaced.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One index belongs to the present places, and close drops it.
   */
  public hear(location?: string): boolean {
    if (this.places.places.length === 0) {
      this.named = undefined;
      return false;
    }
    if (location === undefined) {
      if (
        this.places.places.some(
          (place) =>
            place.kind !== "directory" &&
            place.kind !== "file" &&
            this.moved(place),
        )
      )
        this.places.hear();
      return false;
    }
    const resolved = path.resolve(location);
    const key = PlaceWatch.candidateKey(resolved);
    const { above, ends } = this.namedPlaces();
    if (!ends.has(key) && !above.has(key)) return false;
    this.places.hear(resolved);
    return ends.get(resolved) === true && !this.topology.holds(resolved);
  }

  /**
   * What an event can name about the present places. A build over many edits
   * hears each of them, and an unresolved package has a place in every
   * `node_modules` directory above its importer (samchon/ttsc#3441).
   */
  private namedPlaces(): NamedPlaces {
    const { places } = this.places;
    if (this.named?.places === places) return this.named;
    const above = new Set<string>();
    const ends = new Map<string, boolean>();
    for (const { kind, path: place } of places) {
      if (kind === "directory") continue;
      const resolved = path.resolve(place);
      const key = PlaceWatch.candidateKey(resolved);
      if (!ends.has(key)) ends.set(key, false);
      // The members can have been found through the same link.
      if (kind !== "link") ends.set(resolved, true);
      // What a directory above it took along names nothing below that.
      if (kind === "file") continue;
      for (
        let directory = path.dirname(key);
        !above.has(directory);
        directory = path.dirname(directory)
      )
        above.add(directory);
    }
    return (this.named = { above, ends, places });
  }

  /**
   * Take what the topology's question about the members left open: a directory
   * waited for that arrived with something the compiler reads, but with no
   * member. A package without declarations is one (samchon/ttsc#2906). So is a
   * file waited for whose directory came back with it, since that directory
   * alone is named then.
   *
   * @param covered Whether the members, or a movement of them announced
   *   already, tell of what a directory holds.
   * @evidence contracts/common.md#principled-implementation The compiler looked for the directory, so its arrival can resolve the import whether or not a member comes with it.
   * @evidence contracts/common.md#clear-and-simple-design The topology asks about the members first; what they do not tell is decided here, as for every other place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An arrival the members told of is not announced a second time.
   * @evidence contracts/common.md#meaningful-documentation The prose states which directory is meant and gives the case.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller compares the paths.
   * @evidence contracts/performance.md#efficient-algorithms One stat per directory or file waited for and a bounded look into each directory that stands, and none while no import is unresolved.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A place is asked about its present state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public settleArrivals(covered: (directory: string) => boolean): void {
    if (
      this.places.places.some(
        (place) =>
          (place.kind === "directory" || place.kind === "file") &&
          this.moved(place) &&
          !covered(
            place.kind === "directory" ? place.path : path.dirname(place.path),
          ),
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
   * @evidence contracts/performance.md#bound-retention-and-release-resources Watchers, places, their index and the scheduled decision are released.
   */
  public close(): void {
    this.closed = true;
    this.named = undefined;
    this.places.close();
  }

  /** Ask where the present imports were looked for, until the answer is theirs. */
  private async ask(): Promise<void> {
    await Promise.resolve();
    try {
      while (!this.closed && this.stale) {
        const imports = this.imports;
        this.stale = false;
        try {
          const located = await this.topology.locate();
          if (this.closed) break;
          if (this.stale || this.imports !== imports) continue;
          this.install(located);
        } catch (error) {
          if (this.closed) break;
          if (this.stale || this.imports !== imports) continue;
          // A failed lookup or registration must not keep a rejected
          // question in place of the next report (#3481).
          this.stale = true;
          this.topology.onError(error);
        }
        break;
      }
    } finally {
      this.asking = undefined;
    }
  }

  /** Apply the current answer and account for changes during registration. */
  private install(located: ReturnType<typeof locateUnresolvedImports>): void {
    const places = located.places.filter(
      // The topology follows its own members.
      ({ kind, path: file }) => kind !== "found" || !this.topology.holds(file),
    );
    this.places.expect([
      ...places.map((place) =>
        place.kind === "directory"
          ? { ...place, entries: true as const }
          : place,
      ),
      ...passedLinks(places),
    ]);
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
    if (unseen !== undefined)
      this.announce([{ kind: "found", path: unseen }], true);
  }

  /**
   * Whether a place answers otherwise now. A directory does once it holds
   * something the compiler may read, and once another one appeared in it that
   * has to be heard as well.
   */
  private moved(place: Place): boolean {
    if (!UnresolvedImportPlace.moved(place)) return false;
    if (place.kind !== "directory") return true;
    const { directories, holds } = this.topology.inspect(place.path);
    if (holds) return true;
    if (directories.length < 2) return false;
    const known = this.directories();
    return directories.some((directory) => !known.has(directory));
  }

  /** The directories waited for or waited in. */
  private directories(): Set<string> {
    return new Set(
      this.places.places.flatMap(({ kind, path: directory }) =>
        kind === "directory" ? directory : [],
      ),
    );
  }

  /** Request a build, whose report then asks for the places again. */
  private announce(moved: readonly Place[], once: boolean): void {
    const subject = moved.map((place) => place.path).join("\0");
    if (once && this.announced.has(subject)) return;
    if (once) this.announced.add(subject);
    this.stale = true;
    const [first] = moved;
    const arrived = moved.flatMap(({ kind, path: location }) =>
      kind === "directory" || kind === "file" ? location : [],
    );
    this.topology.onAppear(
      moved.length === 1 &&
        first!.kind !== "directory" &&
        first!.kind !== "link"
        ? first!.path
        : undefined,
      arrived,
      arrived.length === moved.length,
    );
  }
}

/** A place, with whether whatever its directory gains counts. */
type Place = UnresolvedImportPlace & { readonly entries?: true };

/** The places other than directories, by the paths an event can name. */
type NamedPlaces = {
  /** The directories above a place that can move with them. */
  readonly above: ReadonlySet<string>;
  /** Folded candidates, with true only at exact non-link spellings. */
  readonly ends: ReadonlyMap<string, boolean>;
  /** The list this index was made from. */
  readonly places: readonly Place[];
};

/**
 * The links passed on the way to the places. Where one leads nowhere, what it
 * names is waited for instead.
 */
function passedLinks(places: readonly UnresolvedImportPlace[]): Place[] {
  const links = new Map<string, string>();
  const visited = new Set<string>();
  for (const { path: location } of places)
    addPassedLinks(location, links, visited);
  return [...links].flatMap(([link, target]): Place[] => {
    if (target !== "") return [{ kind: "link", path: link, target }];
    try {
      const end = path.resolve(
        fs.realpathSync.native(path.dirname(link)),
        fs.readlinkSync(link),
      );
      return [
        { entries: true, kind: "directory", path: end },
        { kind: "file", path: end },
      ];
    } catch {
      // It vanished, and the place beyond it is heard through its directory.
      return [];
    }
  });
}

/** What the watch uses of the topology that owns it. */
type Owner = {
  /** Whether a directory's entries reach the topology now, asked per batch. */
  hears: () => (directory: string) => boolean;
  /** Whether a file is a member of the watched Program. */
  holds: (file: string) => boolean;
  /** Ask the compiler where it looked for the imports it cannot resolve. */
  locate: () => Promise<ReturnType<typeof locateUnresolvedImports>>;
  /** What a directory holds now (`inspectCreatedDirectory`). */
  inspect: (directory: string) => { directories: string[]; holds: boolean };
  /**
   * A place moved, or several did when no single file stands for them.
   * `arrived` names the directories and files among them that appeared, and
   * `alone` tells whether there is nothing else.
   */
  onAppear: (
    location: string | undefined,
    arrived: readonly string[],
    alone: boolean,
  ) => void;
  /** The compiler or a watch failed. */
  onError: (error: unknown) => void;
  openDirectoryWatch: typeof watchDirectory;
};
