import fs from "node:fs";
import path from "node:path";

import { ConfigJsonText } from "../../../internal/ConfigJsonText";
import { appendItems } from "../../../internal/appendItems";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import type { DirectoryReadings } from "./DirectoryReadings";
import type { LocalEntryTimes } from "./LocalEntryTimes";
import { PlaceWatch } from "./PlaceWatch";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { WatchPaths } from "./WatchPaths";
import { addPassedLinks } from "./addPassedLinks";
import { directoryIdentity } from "./directoryIdentity";
import { physicalPathOf } from "./physicalPathOf";
import { changedBeforeRead } from "./planCompilerDirectoryWatchEvent";
import type { watchDirectory } from "./watchDirectory";

/**
 * Watch the links through which the Program's members were found, so that one
 * pointed elsewhere starts a build (samchon/ttsc#2403).
 *
 * A package manager installs another version by moving a link. The Program
 * names a member behind a package link by its physical path, whose directories
 * stay as they were, and the link itself often stands where no member does. Two
 * kinds of links lead to a member:
 *
 * - A `node_modules` directory at or above a member, a scope or an entry of
 *   either that leads to a directory at or above a member.
 * - A directory at or above a member that is a link by its own name, as one
 *   reached by a relative import is.
 *
 * A link may lead through others, as `yarn link` makes them; each of them
 * counts.
 *
 * A link that disappeared is waited for further, since an install removes it
 * before it creates it anew.
 *
 * A directory of packages that stands and cannot be listed hides its links. It
 * is told as a loss, and each build searches it again until it can be listed
 * (samchon/ttsc#3897).
 *
 * So is a package that would stand nearer to a source than the one the Program
 * found: resolution then prefers it, and no member lies there to tell
 * (samchon/ttsc#2418). A package's own folder can hold such a one for the
 * package's sources, as npm nests a version its neighbours do not share. Its
 * directory can appear before its files, so its arrival starts no build by
 * itself: the topology decides it as every created directory and hears what is
 * written inside (samchon/ttsc#2515).
 *
 * One that stood there from the start without supplying anything, as a package
 * that is not built yet, is heard inside for the same reason
 * (samchon/ttsc#2578).
 *
 * Any other package can be one an installed declaration looked for in vain,
 * which `skipLibCheck` tells nobody. So whatever appears in a directory of
 * packages the topology does not hear is handed over to it as well
 * (samchon/ttsc#2542). A name that starts with a dot is no package.
 *
 * Of those that stand already, the manifests of the installed members name the
 * ones their declarations can look for (samchon/ttsc#2603). An install replaces
 * such a package as a whole, which its place shows. Only one linked from
 * outside the installed packages gets its files in place, so it alone is heard
 * inside. A member behind a package link belongs to an installed package too,
 * though its own path names none, as in a workspace (samchon/ttsc#2626).
 *
 * @evidence contracts/common.md#principled-implementation Where a link leads is asked of the filesystem and compared with where it led; one that moved while the build read is told by its own change time.
 * @evidence contracts/common.md#clear-and-simple-design This owner knows which links matter; `PlaceWatch` hears them, and the topology only hands over its members.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package manager's layout is assumed; any link that leads to a member counts.
 * @evidence contracts/common.md#meaningful-documentation The prose states why members alone do not tell, which links count and why a missing one is kept.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports junctions and symbolic links alike, and physical paths come from the native realpath.
 * @evidence contracts/performance.md#efficient-algorithms The search for links lists only node_modules and direct scopes per member ancestor. A scope link cannot enqueue further scopes. Registration rechecks directories it starts hearing.
 * @evidence contracts/performance.md#reuse-equivalent-work A membership with the same directories asks nothing, and a directory of links or a manifest is read again only after its change time moved.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Holders and manifests no member needs are dropped with each new set of directories, and close releases the watchers.
 */
export class MemberLinkWatch {
  /** What each installed member's package depends on, by its directory. */
  private dependencies = new Map<string, Dependencies>();
  private files: ReadonlyMap<string, string> | undefined;
  /** What appeared in each unheard directory of packages, until it is told. */
  private readonly gained = new Map<string, readonly string[]>();
  /** The links read from each `node_modules` or scope directory. */
  private holders = new Map<string, Holder>();
  private members = new Set<string>();
  /** The names of the packages the members belong to. */
  private names: ReadonlySet<string> = new Set();
  private readonly places: PlaceWatch<Link>;
  /** What the topology's registration read, while `follow` runs. */
  private readings: DirectoryReadings | undefined;
  /** Whether a link moved since the build that reported the members began. */
  private stale = false;
  /** The directories of packages that stand and could not be listed. */
  private readonly unread = new Set<string>();

  /**
   * Nothing is read or watched before the first `follow`.
   *
   * @param readDirectory Lists a directory of packages; the filesystem's own by
   *   default.
   * @param realpath Resolves a place to compare it; the filesystem's own by
   *   default.
   */
  public constructor(
    private readonly topology: Owner,
    private readonly readDirectory: typeof fs.readdirSync = fs.readdirSync,
    realpath: Realpath = nativeRealpath,
  ) {
    this.places = new PlaceWatch({
      hears: topology.hears,
      moved: (place) => {
        if (place.entries === true) return this.gains(place.path);
        if (place.target === "" && this.entryAt(place.path) === null)
          return false;
        // Nearly every directory of sources has a place where nothing stands.
        // Resolving one fails, which costs far more than its missing metadata.
        if (
          place.target === "" &&
          WatchFileSnapshot.stat(place.path) === undefined
        )
          return false;
        return stateOf(place, realpath) !== place.target;
      },
      onError: topology.onError,
      lookAgain: topology.lookAgain,
      network: topology.network,
      onMoved: (moved) => {
        const led: Link[] = [];
        const next: Link[] = [];
        const known = new Set(
          [...this.places.places, ...moved].map(({ path: place }) => place),
        );
        for (const place of moved) {
          if (place.entries === true) {
            // A place of its own is decided as one.
            for (const entry of this.gained.get(place.path) ?? [])
              if (!known.has(entry)) topology.onArrived(entry);
            this.gained.delete(place.path);
            next.push(place);
            continue;
          }
          // A nearer `node_modules` can hold no more than ttsc's own cache, so
          // its appearance only brings the packages within reach.
          if (
            place.nearer === true &&
            path.basename(place.path) === "node_modules"
          ) {
            for (const name of this.names)
              next.push({
                nearer: true,
                path: path.join(place.path, name),
                target: "",
              });
            // Any package in it may be one an installed declaration misses.
            if (!topology.hears()(place.path))
              next.push({ entries: true, path: place.path, target: "" });
            continue;
          }
          const target = stateOf(place);
          next.push({ ...place, target });
          if (place.nearer !== true) led.push(place);
          else if (target !== "") topology.onArrived(place.path);
        }
        if (led.length !== 0) {
          this.stale = true;
          topology.onMoved(led.map(({ path: link }) => link));
        }
        return next;
      },
      openDirectoryWatch: topology.openDirectoryWatch,
      stands: (directory) => this.readings?.stands(directory) === true,
    });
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
   * Whether a watch failed and is not open, or the links of a directory of
   * packages are not known.
   */
  public get incomplete(): boolean {
    return this.places.incomplete || this.unknown;
  }

  /**
   * Whether a directory of packages could not be listed, so that a link in it
   * is no place yet and nothing compares it.
   */
  public get unknown(): boolean {
    return this.unread.size !== 0;
  }

  /** Whether an event still waits to be decided. */
  public get pending(): boolean {
    return this.places.pending;
  }

  /**
   * Take the Program's members.
   *
   * @param files The members' paths. The same map stands for the same members.
   * @param since When the build that reported them began. A link nothing heard
   *   that changed after it may have led that build elsewhere.
   * @param readings What the topology read of the directories it hears. One it
   *   settled answers without another look.
   * @evidence contracts/common.md#principled-implementation The links are found from the members' own directories, and every one is compared again once its watch is open.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the directories yields the places; `PlaceWatch` does the rest.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A link newer than the build is reported instead of being taken for the one it read.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what a time adds.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions walk to the root of each disk.
   * @evidence contracts/performance.md#efficient-algorithms Each distinct directory above the members is visited once.
   * @evidence contracts/performance.md#reuse-equivalent-work Equal directories return at once unless a link moved.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only the holders visited now are kept.
   */
  public follow(
    files: ReadonlyMap<string, string>,
    since?: number,
    readings?: DirectoryReadings,
  ): void {
    this.readings = readings;
    try {
      this.followMembers(files, since);
    } catch (error) {
      // The links were not all found, so equal members must not end the search.
      this.stale = true;
      throw error;
    } finally {
      this.readings = undefined;
    }
  }

  private followMembers(
    files: ReadonlyMap<string, string>,
    since: number | undefined,
  ): void {
    const members =
      files === this.files
        ? this.members
        : new Set([...files.values()].map((file) => path.dirname(file)));
    this.files = files;
    // The links of a directory that could not be listed are searched again.
    if (
      !this.stale &&
      this.unread.size === 0 &&
      (members === this.members ||
        (members.size === this.members.size &&
          [...members].every((directory) => this.members.has(directory))))
    ) {
      // A watch the system ended is opened again with the next build.
      if (this.places.incomplete) this.places.settle();
      return;
    }
    this.members = members;
    this.unread.clear();
    const before = new Map(this.holders);
    // One that moved before its event arrived is reported while the target the
    // build found is still known. A directory of packages can be read here.
    this.places.settle();
    // Where a link leads can change without the directory that holds it.
    const last = this.stale ? new Map<string, Holder>() : this.holders;
    const previous = this.stale ? last : before;
    this.stale = false;
    this.holders = new Map();

    const directories = new Set<string>();
    for (let directory of members)
      while (!directories.has(directory)) {
        directories.add(directory);
        directory = path.dirname(directory);
      }
    const links = new Map<string, string>();
    const heard = new Map<string, Link>();
    for (const place of this.places.places) {
      if (place.entries === true) continue;
      heard.set(place.path, place);
      if (place.target === "" && place.nearer !== true)
        links.set(place.path, "");
    }
    const visited = new Set<string>();
    const fresh: Holder[] = [];
    const passed = new Map<string, string>();
    const walked = new Set<string>();
    for (const directory of directories) {
      this.addLinks(directory, links, visited);
      if (path.basename(directory) === "node_modules") continue;
      const holders = [path.join(directory, "node_modules")];
      for (const location of holders) {
        if (this.entryAt(location) === null) continue;
        const holder = this.readHolder(location, last.get(location));
        if (holder === undefined) continue;
        this.holders.set(location, holder);
        appendItems(holders, holder.scopes);
        if (this.isLink(location) && directories.has(physicalPathOf(location)))
          this.addLinks(location, links, visited);
        for (const [link, target] of holder.links)
          if (directories.has(target)) this.addLinks(link, links, visited);
        if (since === undefined || holder === previous.get(location)) continue;
        if (!this.stoodBefore(location, holder.changedAt, since))
          fresh.push(holder);
        // One a source reaches first may have led to a member through others
        // when the build read it.
        if (receivesPackages(directory))
          for (const link of [location, ...holder.links.keys()])
            this.addLinks(link, passed, walked);
      }
    }
    this.names = new Set(
      [...directories, ...links.keys()].flatMap(
        (location) => packageNameOf(location) ?? [],
      ),
    );
    const nearer = this.nearerPlaces(directories, links).filter(
      ({ path: place }) => !links.has(place),
    );
    const named = new Set(nearer.map(({ path: place }) => place));
    for (const place of this.missedPlaces(directories, links))
      if (!links.has(place.path) && !named.has(place.path)) nearer.push(place);
    const raced = (location: string): boolean =>
      since !== undefined &&
      !heard.has(location) &&
      !this.stoodBefore(
        location,
        WatchFileSnapshot.entryChangedAt(location),
        since,
      );
    // Links nothing heard that changed after the build began.
    const moved = new Set(
      since === undefined
        ? []
        : [
            ...links.keys(),
            ...passed.keys(),
            ...fresh.flatMap((holder) => [...holder.links.keys()]),
          ].filter(raced),
    );
    // The build asked for below reads them, so an event that arrives late finds
    // each as it is.
    const read = new Map(
      [...moved]
        .filter((link) => !links.has(link))
        .map((link) => [link, physicalPathOf(link)] as const)
        .filter(([, target]) => target !== ""),
    );
    const hears = this.topology.hears();
    const unheard = [...this.holders.keys()].filter((holder) => !hears(holder));
    this.places.expect([
      ...[...links, ...read].map(([link, target]) => ({ path: link, target })),
      ...nearer.flatMap((place) => {
        if (read.has(place.path)) return [];
        // What it was when last asked, so a change since is still told.
        const asked = heard.get(place.path);
        if (asked?.nearer === true) return asked;
        return place.target === ""
          ? place
          : { ...place, target: stateOf(place) };
      }),
      ...unheard.map((holder) => ({
        entries: true as const,
        path: holder,
        target: "",
      })),
    ]);
    const arrived = new Set<string>();
    if (since !== undefined) {
      if (moved.size !== 0) {
        // The next members are followed from the links alone.
        this.stale = true;
        this.topology.onMoved([]);
      }
      // A link that moved has its build already. Asking for it as an arrival
      // too would start a second one, so it is only heard inside.
      const arrive = (location: string): void => {
        if (moved.has(location)) this.enter(location);
        else this.topology.onArrived(location);
      };
      const entries = new Set(fresh.flatMap(({ entries }) => [...entries]));
      for (const { path: place, target } of nearer)
        if (target !== "" && entries.has(place) && raced(place)) {
          arrive(place);
          arrived.add(place);
        }
      // A package installed while the build ran, which it may have looked for.
      const told = new Set([
        ...links.keys(),
        ...nearer.map(({ path: place }) => place),
      ]);
      const silent = new Set(unheard);
      for (const entry of entries)
        if (
          silent.has(path.dirname(entry)) &&
          !told.has(entry) &&
          !isHidden(entry) &&
          raced(entry)
        )
          arrive(entry);
    }
    // One waited for before is told when it moves.
    for (const { path: place, target, whole } of nearer)
      if (
        target !== "" &&
        whole !== true &&
        heard.get(place)?.nearer !== true &&
        !arrived.has(place)
      )
        this.stand(place, since);
    this.places.settle();
  }

  /**
   * Take an event of a directory the topology hears itself.
   *
   * @param location The entry it names, or none when the names were lost.
   * @param network Whether the entry lies on a network drive (`PlaceWatch`).
   * @returns Whether the entry is one of the links; where it leads is then
   *   compared once the present batch of events is decided. What a nearer
   *   package or `node_modules` holds is left to the topology.
   * @evidence contracts/common.md#principled-implementation The event only asks; the link's target answers.
   * @evidence contracts/common.md#clear-and-simple-design `PlaceWatch` decides as for its own watchers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names compare every link.
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result state both cases.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation `PlaceWatch` compares the names.
   * @evidence contracts/performance.md#efficient-algorithms One lookup per event.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A link is asked about its present target.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public hear(location?: string, network?: boolean): boolean {
    return (
      this.places.hear(location, network) &&
      !this.places.places.some(
        (place) =>
          place.nearer === true && path.relative(place.path, location!) === "",
      )
    );
  }

  /**
   * Those of the given directories that lie in a package this watch waits at no
   * place of, by the innermost package around each. No member was found through
   * it, none could be found there instead, and no installed member's manifest
   * names it. A directory of packages belongs to the package that holds it.
   *
   * @param directories The keys and paths of the directories.
   * @returns Each package, as an import names it, with the keys in it.
   * @evidence contracts/common.md#principled-implementation The places are what resolution can still ask of an installed package.
   * @evidence contracts/common.md#clear-and-simple-design The topology decides what follows; this owner only knows the places.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A package is judged by its places, never by its size or age.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a missing place means.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions walk to the root of each disk.
   * @evidence contracts/performance.md#efficient-algorithms One walk to the innermost package per directory and one lookup.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The places move with each membership.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result transfers to the caller.
   */
  public unnamed(
    directories: ReadonlyMap<string, string>,
  ): { keys: string[]; location: string; name: string }[] {
    const places = new Set(this.places.places.map(({ path: place }) => place));
    const packages = new Map<string, { keys: string[]; name: string }>();
    for (const [key, directory] of directories) {
      let location = directory;
      let name = packageNameOf(location);
      while (name === undefined && path.dirname(location) !== location) {
        location = path.dirname(location);
        name = packageNameOf(location);
      }
      if (name === undefined || places.has(location)) continue;
      const known = packages.get(location);
      if (known !== undefined) known.keys.push(key);
      else
        packages.set(location, {
          keys: [key],
          name: name.split(path.sep).join("/"),
        });
    }
    return [...packages].map(([location, found]) => ({ location, ...found }));
  }

  /**
   * Close every watcher.
   *
   * @evidence contracts/common.md#principled-implementation `PlaceWatch` ignores whatever arrives later.
   * @evidence contracts/common.md#clear-and-simple-design One call ends the owner's life.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The watchers are closed, not muted.
   * @evidence contracts/common.md#meaningful-documentation The summary states the effect.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Each backend closes its own handle.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One visit per watcher.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Closing happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Watchers and the links read are released.
   */
  public close(): void {
    this.dependencies.clear();
    this.gained.clear();
    this.holders.clear();
    this.places.close();
    this.unread.clear();
  }

  /** Read a directory of packages, and tell when its links stay unknown. */
  private readHolder(
    location: string,
    last: Holder | undefined,
  ): Holder | undefined {
    try {
      const holder = readHolder(location, last, this.readDirectory);
      this.unread.delete(location);
      return holder;
    } catch (error) {
      // One that is no directory or vanished has no links.
      if (!WatchPaths.isDirectory(location)) this.unread.delete(location);
      else if (!this.unread.has(location)) {
        this.unread.add(location);
        this.topology.onError(error);
      }
      return undefined;
    }
  }

  /**
   * Whether entries appeared in a directory of packages since it was last read,
   * which they are then (`gained`). While it is gone, what it held is kept, so
   * its return tells only what is new.
   */
  private gains(location: string): boolean {
    const last = this.holders.get(location);
    const now = this.readHolder(location, last);
    if (now === undefined || now === last) return false;
    this.holders.set(location, now);
    const entries = [...now.entries].filter(
      (entry) => last?.entries.has(entry) !== true && !isHidden(entry),
    );
    if (entries.length === 0) return false;
    this.gained.set(location, entries);
    return true;
  }

  /**
   * Whether an entry whose own time is `time` stood as it is before a read that
   * began at `since` by the clock of this computer.
   */
  private stoodBefore(
    location: string,
    time: number | undefined,
    since: number,
  ): boolean {
    return changedBeforeRead(
      this.topology.times?.changedAt(location, time) ?? time,
      since,
    );
  }

  /**
   * Have a nearer package heard that stands already and supplies no member, as
   * one that is not built yet. What changed in it since the build began, or
   * before its watches opened, was announced to nothing, so it is then told as
   * an arrival. Files appear, leave and are renamed in the time of their
   * directory, and only a manifest decides by its content.
   */
  private stand(location: string, since: number = Date.now()): void {
    const directories = this.enter(location);
    const moved = (place: string): boolean => {
      const changedAt = WatchFileSnapshot.changedAt(
        WatchFileSnapshot.stat(place),
      );
      return (
        changedAt !== undefined && !this.stoodBefore(place, changedAt, since)
      );
    };
    if (
      directories.some(
        (directory) =>
          moved(directory) || moved(path.join(directory, "package.json")),
      )
    )
      this.topology.onArrived(location);
  }

  /** Have a package heard inside, and answer its directories. */
  private enter(location: string): readonly string[] {
    const directories: string[] = [];
    const pending = [location];
    for (
      let directory = pending.pop();
      directory !== undefined;
      directory = pending.pop()
    ) {
      let entries: fs.Dirent[];
      try {
        entries = this.readDirectory(directory, { withFileTypes: true });
      } catch {
        // One that is a file, vanished or cannot be read holds nothing.
        continue;
      }
      directories.push(directory);
      for (const entry of entries)
        // Its own packages supply nothing while it supplies nothing itself.
        if (
          entry.isDirectory() &&
          !entry.name.startsWith(".") &&
          entry.name !== "node_modules"
        )
          pending.push(path.join(directory, entry.name));
    }
    this.topology.onStanding(directories);
    return directories;
  }

  /**
   * Where a package of a member can stand nearer to a source than the
   * `node_modules` that supplies it, and whether one stands there that holds no
   * member. Only directories below such a `node_modules` count, and of an
   * installed package only its own folder. A `node_modules` none stands at yet
   * is waited for above it too: an installed declaration may miss a package
   * that would appear there.
   */
  private nearerPlaces(
    directories: ReadonlySet<string>,
    links: ReadonlyMap<string, string>,
  ): Link[] {
    const places: Link[] = [];
    if (this.names.size === 0) return places;
    const answers = new Map<string, boolean>();
    const supplied = (directory: string): boolean => {
      const known = answers.get(directory);
      if (known !== undefined) return known;
      const parent = path.dirname(directory);
      const answer =
        parent !== directory &&
        (this.holders.has(path.join(parent, "node_modules")) ||
          supplied(parent));
      answers.set(directory, answer);
      return answer;
    };
    for (const directory of directories) {
      if (!receivesPackages(directory)) continue;
      const holder = path.join(directory, "node_modules");
      // It stands, and the next build searches it again.
      if (this.unread.has(holder)) continue;
      if (!this.holders.has(holder)) {
        places.push({ nearer: true, path: holder, target: "" });
        continue;
      }
      if (!supplied(directory)) continue;
      const target = links.get(holder) || holder;
      for (const name of this.names) {
        const place = path.join(holder, name);
        // A member's own directory tells when it goes, and where the holder is
        // a link, that link tells when it leads elsewhere.
        if (directories.has(place) || directories.has(path.join(target, name)))
          continue;
        const taken = this.holders.get(path.dirname(place))?.entries.has(place);
        places.push({
          nearer: true,
          path: place,
          target: taken === true ? PRESENT : "",
        });
      }
    }
    return places;
  }

  /**
   * The packages an installed member depends on that stand where it finds them
   * and hold no member. A dependency that stands nowhere is told once it
   * appears.
   */
  private missedPlaces(
    directories: ReadonlySet<string>,
    links: ReadonlyMap<string, string>,
  ): Link[] {
    const last = this.dependencies;
    this.dependencies = new Map();
    const places = new Map<string, Link>();
    const installed = new Set<string>();
    for (const directory of directories)
      if (packageNameOf(directory) !== undefined) installed.add(directory);
    for (const [link, target] of links)
      if (target !== "" && packageNameOf(link) !== undefined)
        installed.add(target);
    for (const directory of installed) {
      const dependencies = readDependencies(directory, last.get(directory));
      this.dependencies.set(directory, dependencies);
      for (const name of dependencies.names) {
        const place = this.standingAt(directory, name);
        if (place === undefined || places.has(place) || directories.has(place))
          continue;
        places.set(place, {
          nearer: true,
          path: place,
          target: PRESENT,
          whole: physicalPathOf(place).split(path.sep).includes("node_modules"),
        });
      }
    }
    return [...places.values()];
  }

  /**
   * What the topology's settled reading holds at a location: null for nothing,
   * undefined where only the filesystem can tell.
   */
  private entryAt(location: string): fs.Dirent | null | undefined {
    return this.readings?.entry(location);
  }

  /**
   * Whether a location is a link. A Windows listing marks every reparse point
   * as one, so a marked entry is confirmed by its own metadata.
   */
  private isLink(location: string): boolean {
    const entry = this.entryAt(location);
    if (entry !== undefined && entry?.isSymbolicLink() !== true) return false;
    try {
      return fs.lstatSync(location).isSymbolicLink();
    } catch {
      return false;
    }
  }

  /** Add the links passed on the way to a location (`addPassedLinks`). */
  private addLinks(
    location: string,
    links: Map<string, string>,
    visited: Set<string>,
  ): void {
    addPassedLinks(location, links, visited, (passed) => this.isLink(passed));
  }

  /** Where resolution finds a package's directory from another one. */
  private standingAt(directory: string, name: string): string | undefined {
    for (let above = directory; ; ) {
      const place = path.join(above, "node_modules", name);
      if (this.holders.get(path.dirname(place))?.entries.has(place))
        return place;
      const parent = path.dirname(above);
      if (parent === above) return undefined;
      above = parent;
    }
  }
}

/** A link, or a place none stands at yet, and where it leads. */
type Link = {
  /** Whether it is a directory of packages, whose new entries are told. */
  entries?: true;
  /**
   * Whether a package found farther up, or one no member supplies, would be
   * found here instead.
   */
  nearer?: boolean;
  path: string;
  /**
   * The physical path, empty while it leads nowhere. A nearer package's also
   * names the directory itself, since another one can take its path.
   */
  target: string;
  /** Whether it is only ever replaced as a whole, as an installed one is. */
  whole?: boolean;
};

/** The packages one manifest names, and when it changed. */
type Dependencies = {
  changedAt: number | undefined;
  names: readonly string[];
};

/** Stands for a nearer package whose state was not read yet. */
const PRESENT = "present";

/** What one directory of packages holds. */
type Holder = {
  changedAt: number | undefined;
  /** The paths of all its entries. */
  entries: ReadonlySet<string>;
  /** Its links, each with the physical path it leads to. */
  links: ReadonlyMap<string, string>;
  /** Its scopes, which hold packages of their own. */
  scopes: readonly string[];
};

/** Names the physical path of a location, or throws where nothing stands. */
type Realpath = (location: string) => string;

/** What the watch uses of the topology that owns it. */
type Owner = {
  /** Whether a directory's entries reach the topology now, asked per batch. */
  hears: () => (directory: string) => boolean;
  /**
   * A package appeared nearer to a source than the one the Program found, or
   * where the topology does not hear it. It may be empty yet.
   */
  onArrived: (location: string) => void;
  /** Something failed, as `PlaceWatch` tells it. */
  onError: (error: unknown, cause?: "watch") => void;
  /** What `PlaceWatch` needs where an answer of the system can be old. */
  lookAgain?: (directory: string, look: () => void) => void;
  network?: (directory: string) => boolean;
  /**
   * Links lead elsewhere than the last build found them; none is named when one
   * that led to no member then may have moved.
   */
  onMoved: (links: readonly string[]) => void;
  /** Directories of a package to hear, which stood when the build read. */
  onStanding: (directories: readonly string[]) => void;
  openDirectoryWatch: typeof watchDirectory;
  /** Gives the time of an entry by this clock; its own time by default. */
  times?: LocalEntryTimes;
};

/**
 * Read a directory of packages, or keep `last` while its entries stand. One
 * whose time cannot tell a later change is read again. Throws when it cannot be
 * listed.
 */
function readHolder(
  location: string,
  last: Holder | undefined,
  readDirectory: typeof fs.readdirSync,
): Holder | undefined {
  const readAt = Date.now();
  const changedAt = WatchFileSnapshot.changedAt(
    WatchFileSnapshot.stat(location),
  );
  if (changedAt === undefined) return undefined;
  if (last?.changedAt === changedAt) return last;
  const entries = new Set<string>();
  const links = new Map<string, string>();
  const scopes: string[] = [];
  const packages = path.basename(location) === "node_modules";
  for (const entry of readDirectory(location, { withFileTypes: true })) {
    const child = path.join(location, entry.name);
    entries.add(child);
    if (entry.isSymbolicLink()) links.set(child, physicalPathOf(child));
    else if (!entry.isDirectory()) continue;
    // Only node_modules holds scopes. A second @ entry is a package,
    // even when it links straight back to node_modules (#3560).
    if (packages && entry.name.startsWith("@")) scopes.push(child);
  }
  return {
    changedAt: changedBeforeRead(changedAt, readAt) ? changedAt : undefined,
    entries,
    links,
    scopes,
  };
}

/**
 * Read what a package depends on, or keep `last` while its manifest stands. One
 * whose time cannot tell a later change is read again.
 */
function readDependencies(
  directory: string,
  last: Dependencies | undefined,
): Dependencies {
  const manifest = path.join(directory, "package.json");
  const readAt = Date.now();
  const changedAt = WatchFileSnapshot.changedAt(
    WatchFileSnapshot.stat(manifest),
  );
  if (changedAt === undefined) return { changedAt, names: [] };
  if (last?.changedAt === changedAt) return last;
  const names = new Set<string>();
  try {
    const parsed = ConfigJsonText.parse(
      fs.readFileSync(manifest, "utf8"),
    ) as Record<string, object | null | undefined>;
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ])
      for (const name of Object.keys(parsed[field] ?? {})) names.add(name);
  } catch {
    // One that vanished or cannot be parsed names no package.
  }
  return {
    changedAt: changedBeforeRead(changedAt, readAt) ? changedAt : undefined,
    names: [...names],
  };
}

/** Whether no import can name an entry of a directory of packages. */
function isHidden(location: string): boolean {
  return path.basename(location).startsWith(".");
}

/** The package an entry of `node_modules`, or of a scope in it, stands for. */
function packageNameOf(location: string): string | undefined {
  const name = path.basename(location);
  const parent = path.dirname(location);
  const holder = path.basename(parent);
  if (holder === "node_modules") return /^[@.]/.test(name) ? undefined : name;
  return holder.startsWith("@") &&
    path.basename(path.dirname(parent)) === "node_modules"
    ? path.join(holder, name)
    : undefined;
}

/**
 * Whether an install puts a `node_modules` into a directory: into any outside
 * the installed packages, and into a package's own folder.
 */
function receivesPackages(directory: string): boolean {
  return (
    packageNameOf(directory) !== undefined ||
    !directory.split(path.sep).includes("node_modules")
  );
}

/** What a place is compared by. */
function stateOf(
  { nearer, path: location }: Link,
  realpath?: Realpath,
): string {
  const target = physicalPathOf(location, realpath);
  return nearer === true && target !== ""
    ? `${target}\0${directoryIdentity(location) ?? ""}`
    : target;
}
