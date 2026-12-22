import fs from "node:fs";
import path from "node:path";

import { PlaceWatch } from "./PlaceWatch";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { changedBeforeRead } from "./planCompilerDirectoryWatchEvent";
import type { watchDirectory } from "./watchDirectory";

/**
 * Watch the links through which the Program's members were found, so that one
 * pointed elsewhere starts a build (samchon/ttsc#2403).
 *
 * A package manager installs another version by moving a link. The Program names
 * a member behind a package link by its physical path, whose directories stay as
 * they were, and the link itself often stands where no member does. Two kinds
 * of links lead to a member:
 *
 * - A `node_modules` directory at or above a member, a scope or an entry of either
 *   that leads to a directory at or above a member.
 * - A directory at or above a member that is a link by its own name, as one
 *   reached by a relative import is.
 *
 * A link may lead through others, as `yarn link` makes them; each of them
 * counts.
 *
 * A link that disappeared is waited for further, since an install removes it
 * before it creates it anew.
 *
 * So is a package that would stand nearer to a source than the one the Program
 * found: resolution then prefers it, and no member lies there to tell
 * (samchon/ttsc#2418). A package's own folder can hold such a one for the
 * package's sources, as npm nests a version its neighbours do not share.
 *
 * @evidence contracts/common.md#principled-implementation Where a link leads is asked of the filesystem and compared with where it led; one that moved while the build read is told by its own change time.
 * @evidence contracts/common.md#clear-and-simple-design This owner knows which links matter; `PlaceWatch` hears them, and the topology only hands over its members.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package manager's layout is assumed; any link that leads to a member counts.
 * @evidence contracts/common.md#meaningful-documentation The prose states why members alone do not tell, which links count and why a missing one is kept.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports junctions and symbolic links alike, and physical paths come from the native realpath.
 * @evidence contracts/performance.md#efficient-algorithms One lookup per directory at or above a member; the links of one `node_modules` directory are read together.
 * @evidence contracts/performance.md#reuse-equivalent-work A membership with the same directories asks nothing, and a directory of links is read again only after its change time moved.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Holders no member needs are dropped with each new set of directories, and close releases the watchers.
 */
export class MemberLinkWatch {
  private files: ReadonlyMap<string, string> | undefined;
  /** The links read from each `node_modules` or scope directory. */
  private holders = new Map<string, Holder>();
  private members = new Set<string>();
  /** The names of the packages the members belong to. */
  private names: ReadonlySet<string> = new Set();
  private readonly places: PlaceWatch<Link>;
  /** Whether a link moved since the members were handed over. */
  private stale = false;

  /**
   * Nothing is read or watched before the first `follow`.
   *
   * @param readDirectory Lists a directory of packages; the filesystem's own by
   *   default.
   */
  public constructor(
    private readonly topology: Owner,
    private readonly readDirectory: typeof fs.readdirSync = fs.readdirSync,
  ) {
    this.places = new PlaceWatch({
      hears: topology.hears,
      moved: ({ path: link, target }) => targetOf(link) !== target,
      onError: topology.onError,
      onMoved: (moved) => {
        // A nearer `node_modules` can hold no more than ttsc's own cache, so
        // its appearance only brings the packages within reach.
        const appeared = moved.filter(
          (place) =>
            place.nearer === true &&
            path.basename(place.path) === "node_modules",
        );
        const led = moved.filter((place) => !appeared.includes(place));
        if (led.length !== 0) {
          this.stale = true;
          topology.onMoved(led.map(({ path: link }) => link));
        }
        return [
          ...led.map(({ path: link }) => ({
            path: link,
            target: targetOf(link),
          })),
          ...appeared.flatMap(({ path: holder }) =>
            [...this.names].map((name) => ({
              nearer: true,
              path: path.join(holder, name),
              target: "",
            })),
          ),
        ];
      },
      openDirectoryWatch: topology.openDirectoryWatch,
    });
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
   * @evidence contracts/common.md#principled-implementation The links are found from the members' own directories, and every one is compared again once its watch is open.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the directories yields the places; `PlaceWatch` does the rest.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A link newer than the build is reported instead of being taken for the one it read.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what a time adds.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions walk to the root of each disk.
   * @evidence contracts/performance.md#efficient-algorithms Each distinct directory above the members is visited once.
   * @evidence contracts/performance.md#reuse-equivalent-work Equal directories return at once unless a link moved.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only the holders visited now are kept.
   */
  public follow(files: ReadonlyMap<string, string>, since?: number): void {
    const members =
      files === this.files
        ? this.members
        : new Set([...files.values()].map((file) => path.dirname(file)));
    this.files = files;
    if (
      !this.stale &&
      (members === this.members ||
        (members.size === this.members.size &&
          [...members].every((directory) => this.members.has(directory))))
    ) {
      // A watch the system ended is opened again with the next build.
      if (this.places.incomplete) this.places.settle();
      return;
    }
    this.members = members;
    // One that moved before its event arrived is reported while the target the
    // build found is still known.
    this.places.settle();
    // Where a link leads can change without the directory that holds it.
    const previous = this.stale ? new Map<string, Holder>() : this.holders;
    this.stale = false;
    this.holders = new Map();

    const directories = new Set<string>();
    for (let directory of members)
      while (!directories.has(directory)) {
        directories.add(directory);
        directory = path.dirname(directory);
      }
    const links = new Map<string, string>();
    const heard = new Set<string>();
    for (const { nearer, path: link, target } of this.places.places) {
      heard.add(link);
      if (target === "" && nearer !== true) links.set(link, target);
    }
    const visited = new Set<string>();
    const fresh: Holder[] = [];
    const passed = new Map<string, string>();
    const walked = new Set<string>();
    for (const directory of directories) {
      addLinks(directory, links, visited);
      if (path.basename(directory) === "node_modules") continue;
      const holders = [path.join(directory, "node_modules")];
      for (const location of holders) {
        const holder = readHolder(
          location,
          previous.get(location),
          this.readDirectory,
        );
        if (holder === undefined) continue;
        this.holders.set(location, holder);
        holders.push(...holder.scopes);
        if (isLink(location) && directories.has(targetOf(location)))
          addLinks(location, links, visited);
        for (const [link, target] of holder.links)
          if (directories.has(target)) addLinks(link, links, visited);
        if (since === undefined || holder === previous.get(location)) continue;
        if (!changedBeforeRead(holder.changedAt, since)) fresh.push(holder);
        // One a source reaches first may have led to a member through others
        // when the build read it.
        if (receivesPackages(directory))
          for (const link of [location, ...holder.links.keys()])
            addLinks(link, passed, walked);
      }
    }
    this.names = new Set(
      [...directories, ...links.keys()].flatMap(
        (location) => packageNameOf(location) ?? [],
      ),
    );
    const nearer = this.nearerPlaces(directories);
    this.places.expect([
      ...[...links].map(([link, target]) => ({ path: link, target })),
      ...nearer.absent.map((place) => ({
        nearer: true,
        path: place,
        target: "",
      })),
    ]);
    const doubtful = fresh.flatMap((holder) =>
      [...holder.entries].filter(
        (entry) => holder.links.has(entry) || nearer.present.has(entry),
      ),
    );
    if (
      since !== undefined &&
      [...links.keys(), ...passed.keys(), ...doubtful].some(
        (link) =>
          !heard.has(link) && !changedBeforeRead(linkChangedAt(link), since),
      )
    )
      this.topology.onMoved([]);
    this.places.settle();
  }

  /**
   * Take an event of a directory the topology hears itself.
   *
   * @param location The entry it names, or none when the names were lost.
   * @returns Whether the entry is one of the links; where it leads is then
   *   compared once the present batch of events is decided.
   * @evidence contracts/common.md#principled-implementation The event only asks; the link's target answers.
   * @evidence contracts/common.md#clear-and-simple-design `PlaceWatch` decides as for its own watchers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names compare every link.
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result state both cases.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation `PlaceWatch` compares the names.
   * @evidence contracts/performance.md#efficient-algorithms One lookup per event.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A link is asked about its present target.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public hear(location?: string): boolean {
    return (
      this.places.hear(location) &&
      // What a new one holds beside packages is the topology's to decide.
      path.basename(location!) !== "node_modules"
    );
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
    this.places.close();
    this.holders.clear();
  }

  /**
   * Where a package of a member can stand nearer to a source than the
   * `node_modules` that supplies it. Only directories below such a one count,
   * and of an installed package only its own folder.
   */
  private nearerPlaces(directories: ReadonlySet<string>): {
    absent: string[];
    present: Set<string>;
  } {
    const absent: string[] = [];
    const present = new Set<string>();
    if (this.names.size === 0) return { absent, present };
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
      if (!receivesPackages(directory) || !supplied(directory)) continue;
      const holder = path.join(directory, "node_modules");
      if (!this.holders.has(holder)) {
        absent.push(holder);
        continue;
      }
      for (const name of this.names) {
        const place = path.join(holder, name);
        if (this.holders.get(path.dirname(place))?.entries.has(place))
          present.add(place);
        else absent.push(place);
      }
    }
    return { absent, present };
  }
}

/** A link, or a place none stands at yet, and where it leads. */
type Link = {
  /** Whether a package found farther up would be found here instead. */
  nearer?: boolean;
  path: string;
  /** The physical path, empty while it leads nowhere. */
  target: string;
};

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

/** What the watch uses of the topology that owns it. */
type Owner = {
  /** Whether a directory's entries reach the topology now, asked per batch. */
  hears: () => (directory: string) => boolean;
  /** A watch failed. */
  onError: (error: unknown) => void;
  /**
   * Links lead elsewhere than the last build found them; none is named when one
   * that led to no member then may have moved.
   */
  onMoved: (links: readonly string[]) => void;
  openDirectoryWatch: typeof watchDirectory;
};

/**
 * Read a directory of packages, or keep `last` while its entries stand. One
 * whose time cannot tell a later change is read again.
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
  try {
    for (const entry of readDirectory(location, { withFileTypes: true })) {
      const child = path.join(location, entry.name);
      entries.add(child);
      if (entry.isSymbolicLink()) links.set(child, targetOf(child));
      else if (!entry.isDirectory()) continue;
      if (entry.name.startsWith("@")) scopes.push(child);
    }
  } catch {
    // One that is no directory, vanished or cannot be read names no package.
    return undefined;
  }
  return {
    changedAt: changedBeforeRead(changedAt, readAt) ? changedAt : undefined,
    entries,
    links,
    scopes,
  };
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
 * Add every link passed on the way to a location, each with the physical path
 * it leads to: those above it, itself, and those its own target passes.
 */
function addLinks(
  location: string,
  links: Map<string, string>,
  visited: Set<string>,
): void {
  if (visited.has(location)) return;
  visited.add(location);
  const parent = path.dirname(location);
  if (parent === location) return;
  addLinks(parent, links, visited);
  if (!isLink(location)) return;
  links.set(location, targetOf(location));
  try {
    // A relative target starts at the directory that physically holds the link.
    const target = path.resolve(
      fs.realpathSync.native(parent),
      fs.readlinkSync(location),
    );
    addLinks(target, links, visited);
  } catch {
    // It vanished; its own place tells.
  }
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

function isLink(location: string): boolean {
  try {
    return fs.lstatSync(location).isSymbolicLink();
  } catch {
    return false;
  }
}

function linkChangedAt(link: string): number | undefined {
  try {
    return WatchFileSnapshot.changedAt(fs.lstatSync(link, { bigint: true }));
  } catch {
    return undefined;
  }
}

function targetOf(link: string): string {
  try {
    return fs.realpathSync.native(link);
  } catch {
    return "";
  }
}
