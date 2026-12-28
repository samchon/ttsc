import fs from "node:fs";
import path from "node:path";

import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { attemptEach } from "../../../system/process/attemptEach";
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
 * @evidence contracts/portability.md#os-neutral-implementation Node resolves native paths and reads link targets. Folded keys admit candidates on every filesystem. Only exact paths outside the Program take exclusive ownership.
 * @evidence contracts/performance.md#efficient-algorithms One question runs at a time. Empty trees share one directory index per answer. Each inspection checks its children by lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal reports share an answer until a place moves. A failed lookup permits a retry on the next report.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each answer replaces the previous indexes and announcement subjects. A failed lookup retires watches with no remaining places. Close attempts every remaining handle.
 */
export class UnresolvedImportWatch {
  /** Suppress repeated races only across consecutive answers (#3561). */
  private announced = new Set<string>();
  private answering: Set<string> | undefined;
  private asking: Promise<void> | undefined;
  private closed = false;
  /** The directories waited for or waited in, including newly empty trees. */
  private readonly directories = new Set<string>();
  private imports = "";
  private named: NamedPlaces | undefined;
  private readonly places: PlaceWatch<Place>;
  /** Whether the compiler failed to answer the last question. */
  private refused = false;
  /** Whether the places have to be asked for again. */
  private stale = false;

  /** Nothing is asked or watched before the first `follow`. */
  public constructor(private readonly topology: Owner) {
    this.places = new PlaceWatch({
      hears: topology.hears,
      moved: (place) => {
        if (place.kind !== "manifest") return this.moved(place);
        const stamp = UnresolvedImportPlace.stamp(place.path);
        if (stamp === place.stamp) return false;
        // A repeated race can need no build but still needs a watch. Keep
        // the exact observation that detected the change as its baseline.
        place.stamp = stamp;
        return true;
      },
      onError: topology.onError,
      lookAgain: topology.lookAgain,
      network: topology.network,
      onMoved: (moved, renew) => {
        this.named = undefined;
        const told: Place[] = [];
        const kept: Place[] = [];
        for (const place of moved)
          if (place.kind === "directory") this.directories.delete(place.path);
        for (const place of moved) {
          if (place.kind === "manifest") renew(place);
          const inside =
            place.kind === "directory"
              ? topology.inspect(place.path)
              : undefined;
          if (inside === undefined || inside.holds) {
            told.push(place);
            continue;
          }
          for (const directory of [place.path, ...inside.directories]) {
            if (this.directories.has(directory)) continue;
            this.directories.add(directory);
            kept.push({ entries: true, kind: "directory", path: directory });
          }
        }
        if (told.length !== 0) this.announce(told);
        return kept;
      },
      openDirectoryWatch: topology.openDirectoryWatch,
    });
  }

  /**
   * Take what the last build left unresolved.
   *
   * A different question drops the old names immediately. Its answer can reuse
   * directory watches. If the lookup fails, only places still under observation
   * for the same question can keep their watches (#3526).
   *
   * @param imports Equal texts stand for equal imports; empty for none.
   * @evidence contracts/common.md#principled-implementation A new question, a reported move or a lookup failure calls for a fresh answer. Other reports recheck the current places and watch coverage.
   * @evidence contracts/common.md#clear-and-simple-design One call per completed build carries every transition.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Places of other imports are never kept as an answer for these.
   * @evidence contracts/common.md#meaningful-documentation The parameter defines equality and emptiness. The summary explains watch ownership across lookup failures.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The text is compared as given.
   * @evidence contracts/performance.md#efficient-algorithms One comparison, then the work the class states.
   * @evidence contracts/performance.md#reuse-equivalent-work Equal imports keep their places until a new answer replaces them or a move removes them.
   * @evidence contracts/performance.md#bound-retention-and-release-resources An empty report retires all subscriptions synchronously. A replacement lookup can reuse the previous handles until it succeeds or fails.
   */
  public follow(imports: string): void {
    if (this.closed) return;
    if (imports !== this.imports) {
      this.imports = imports;
      this.announced.clear();
      this.directories.clear();
      this.named = undefined;
      this.places.expect([]);
      this.refused = false;
      this.stale = imports !== "";
    }
    if (this.stale) this.asking ??= this.ask();
    else this.places.settle();
  }

  /**
   * Take an event of a directory the topology hears itself.
   *
   * @param location The entry it names, or none when the names were lost.
   * @returns Whether the entry exactly names a file or manifest waited for and
   *   the topology has no member there. Only then can this watch take sole
   *   responsibility for the event (#3480).
   * @evidence contracts/common.md#principled-implementation The event only asks the question the place's present state answers.
   * @evidence contracts/common.md#clear-and-simple-design `PlaceWatch` decides as for its own watchers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names ask the places the topology's own search passes over. That search names the files that appeared, and the topology asks for the rest after it (`settleArrivals`).
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result state both cases.
   * @evidence contracts/portability.md#os-neutral-implementation A folded spelling prompts a check. The topology's own member lookup and exact spelling decide exclusive delivery.
   * @evidence contracts/performance.md#efficient-algorithms Indexing visits each place and its new ancestors once. A named event then needs bounded lookups. A lost name can require checking every place.
   * @evidence contracts/performance.md#reuse-equivalent-work Every event shares one index until the places are replaced.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One index belongs to the present places, and close drops it.
   */
  public hear(location?: string, network?: boolean): boolean {
    if (this.places.places.length === 0) return false;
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
    this.places.hear(resolved, network);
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
   * alone is named then. A search after lost names passes over what is older
   * than the build, so a file whose absence was an old answer of a network
   * drive is left open too (samchon/ttsc#3802).
   *
   * @param covered Whether the members, or a movement of them announced
   *   already, tell of the place. It gets the directory waited for, or the one
   *   that holds the file.
   * @evidence contracts/common.md#principled-implementation The compiler looked for the directory, so its arrival can resolve the import whether or not a member comes with it.
   * @evidence contracts/common.md#clear-and-simple-design The topology asks about the members first; what they do not tell is decided here, as for every other place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An arrival the members told of is not announced a second time.
   * @evidence contracts/common.md#meaningful-documentation The prose states which directory is meant and gives the case.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller compares the paths.
   * @evidence contracts/performance.md#efficient-algorithms One stat per directory or file waited for and a bounded look into each directory that stands, and none while no import is unresolved.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A place is asked about its present state.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public settleArrivals(
    covered: (directory: string, kind: "directory" | "file") => boolean,
  ): void {
    if (
      this.places.places.some(
        (place) =>
          (place.kind === "directory" || place.kind === "file") &&
          this.moved(place) &&
          !covered(
            place.kind === "directory" ? place.path : path.dirname(place.path),
            place.kind,
          ),
      )
    )
      this.places.hear();
  }

  /**
   * Open again what failed and is not open.
   *
   * @returns Whether anything was closed.
   * @evidence contracts/common.md#principled-implementation `PlaceWatch` knows which of its watches failed and stayed closed.
   * @evidence contracts/common.md#clear-and-simple-design The topology asks its owners alike and keeps the delay itself.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is claimed open; the next question tells again.
   * @evidence contracts/common.md#meaningful-documentation The prose states the effect and the answer.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method passes a question on.
   * @evidence contracts/performance.md#efficient-algorithms It visits the failed directories, normally none.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each attempt asks the system anew.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  public reopen(): boolean {
    return this.places.reopen();
  }

  /**
   * Whether a watch failed and is not open, or the places are unknown because
   * the compiler has yet to answer for them. The next report of a build repairs
   * both.
   */
  public get incomplete(): boolean {
    return this.stale || this.places.incomplete;
  }

  /**
   * Whether the last question failed, so that nobody knows the places. One that
   * moved asks for them again too, but it was announced.
   */
  public get unknown(): boolean {
    return this.refused;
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
    this.imports = "";
    this.announced.clear();
    this.directories.clear();
    this.named = undefined;
    this.places.close();
  }

  /** Ask where the present imports were looked for, until the answer is theirs. */
  private async ask(): Promise<void> {
    await Promise.resolve();
    try {
      while (!this.closed && this.stale) {
        const imports = this.imports;
        this.refused = false;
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
          this.refused = true;
          this.stale = true;
          // Without an answer to reconcile them, retire unused watches even
          // if reporting one failure throws. A recheck can still have places.
          attemptEach(
            [error],
            (failure) => this.topology.onError(failure),
            () => {
              if (this.places.places.length === 0) this.places.settle();
            },
          );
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
    const expected = places.map((place): Place => {
      if (place.kind === "directory") return { ...place, entries: true };
      // Renewals update our own stamp, leaving the compiler's report intact.
      return place.kind === "manifest" ? { ...place } : place;
    });
    for (const link of passedLinks(places)) expected.push(link);
    this.directories.clear();
    for (const place of expected)
      if (place.kind === "directory") this.directories.add(place.path);
    this.places.expect(expected);
    this.named = undefined;
    const answering = (this.answering = new Set<string>());
    try {
      this.places.settle();
      if (this.closed) return;
      const hears = this.topology.hears();
      const unseen = located.files.find(
        (file) =>
          !this.topology.holds(file) &&
          (hears(path.dirname(file)) === false ||
            WatchFileSnapshot.stat(file) === undefined),
      );
      if (unseen !== undefined)
        this.announce([{ kind: "found", path: unseen }]);
      if (!this.closed) this.announced = answering;
    } finally {
      this.answering = undefined;
    }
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
    return directories.some((directory) => !this.directories.has(directory));
  }

  /** Request a build, whose report then asks for the places again. */
  private announce(moved: readonly Place[]): void {
    if (this.answering) {
      const subject = moved
        .map((place) =>
          place.kind === "manifest"
            ? `${place.path}\0${place.stamp}`
            : place.path,
        )
        .join("\0");
      if (this.answering.has(subject)) return;
      this.answering.add(subject);
      if (this.announced.has(subject)) return;
    } else this.announced.clear();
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
        nativeRealpath(path.dirname(link)),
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
  /** The compiler or a watch failed, told as `PlaceWatch` tells it. */
  onError: (error: unknown, cause?: "watch") => void;
  /** What `PlaceWatch` needs where an answer of the system can be old. */
  lookAgain?: (directory: string, look: () => void) => void;
  network?: (directory: string) => boolean;
  openDirectoryWatch: typeof watchDirectory;
};
