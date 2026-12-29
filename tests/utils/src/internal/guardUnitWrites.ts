import type fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Refuse every write below the protected folders, except in the open ones.
 *
 * A case writes only into its temporary folder. A file it leaves in the
 * checkout or in the user's home changes the next case, the next run or the
 * user's own work. The path is judged as it is spelled and then at the place it
 * leads to, so a link in the temporary folder opens no way out of it. A write
 * that acts on the link itself, such as removing it, is judged at the link.
 *
 * @param target Module object whose functions are replaced, with its promises.
 * @param places Absolute folders that are protected, those open in them, and
 *   the beginnings of names that are open too, for a folder named at random.
 * @param refuse Records the refused deed and throws.
 * @evidence contracts/common.md#principled-implementation Every public function of fs that creates, changes or removes a name is wrapped at the argument that names its target, and open is judged by its flags, which also covers write streams. The system's own resolution names the place behind the links.
 * @evidence contracts/common.md#clear-and-simple-design One table names the functions, their arguments and whether they follow a link, and one check serves the synchronous, callback and promise forms.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The original function runs with its own arguments and receiver whenever the write is allowed; a refused one never reaches the disk.
 * @evidence contracts/common.md#meaningful-documentation States why the folders are protected and what a link changes.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and separators decide containment, and each folder counts by its spelled and its physical name, which differ on Windows and macOS. Case is ignored everywhere, so a respelled folder stays protected.
 * @evidence contracts/performance.md#efficient-algorithms A write costs one resolution of its folder, one look at its name and a prefix comparison per protected folder.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every write is judged by its own path, because a link may have changed since the last one.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The replacements hold no state and open nothing.
 */
export function guardUnitWrites(
  target: typeof fs,
  places: {
    guarded: readonly string[];
    open: readonly string[];
    prefixes: readonly string[];
  },
  refuse: (deed: string) => never,
): void {
  // A case may replace these on the module.
  const { lstatSync, readlinkSync } = target;
  const { native: realpath } = target.realpathSync;

  /** The physical name of a folder, of which the end may not exist yet. */
  const settle = (folder: string): string => {
    try {
      return realpath(folder);
    } catch {
      const parent = path.dirname(folder);
      return parent === folder
        ? folder
        : path.join(settle(parent), path.basename(folder));
    }
  };
  const readLink = (file: string): string | undefined => {
    try {
      return lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()
        ? readlinkSync(file)
        : undefined;
    } catch {
      return undefined;
    }
  };
  /** The place a write reaches, also when the last name is a link. */
  const locate = (file: string, follows: boolean): string => {
    // On POSIX ".." after a link leaves the folder the link leads to, so
    // nothing is normalized. Windows resolves ".." in the text of the path.
    let current =
      path.sep === "\\"
        ? path.resolve(file)
        : path.isAbsolute(file)
          ? file
          : `${process.cwd()}${path.sep}${file}`;
    for (let links = 0; ; ++links) {
      const name = path.basename(current);
      if (/^\.{0,2}$/.test(name)) return settle(current);
      const folder = settle(path.dirname(current));
      const place = path.join(folder, name);
      // A separator at the end follows the link too.
      const link =
        (follows || /[\\/]$/.test(file)) && links < MAX_LINKS
          ? readLink(place)
          : undefined;
      if (link === undefined) return place;
      current = path.isAbsolute(link) ? link : `${folder}${path.sep}${link}`;
    }
  };

  const spell = (folders: readonly string[], follow: boolean): string[] =>
    folders
      .flatMap((folder) => [path.resolve(folder), locate(folder, follow)])
      .map((folder) => folder.toLowerCase());
  const guarded = spell(places.guarded, true);
  const open = spell(places.open, true);
  const prefixes = spell(places.prefixes, false);
  const isGuarded = (place: string): boolean => {
    const normalized = place.toLowerCase();
    const lies = (folder: string): boolean =>
      normalized === folder || normalized.startsWith(folder + path.sep);
    return (
      guarded.some(lies) &&
      !open.some(lies) &&
      !prefixes.some((prefix) => normalized.startsWith(prefix))
    );
  };
  const check = (location: unknown, follows: boolean): void => {
    const file =
      typeof location === "string"
        ? location
        : location instanceof URL
          ? fileURLToPath(location)
          : Buffer.isBuffer(location)
            ? String(location)
            : undefined;
    // A descriptor was judged when it was opened.
    if (file === undefined) return;
    const spelled = path.resolve(file);
    if (isGuarded(spelled)) refuse(`write ${spelled}`);
    const place = locate(file, follows);
    if (isGuarded(place)) refuse(`write ${place} through ${spelled}`);
  };

  type Functions = Record<string, (...args: unknown[]) => unknown>;
  const wrap = (owner: Functions, name: string, form: ITarget): void => {
    const original = owner[name];
    if (typeof original !== "function") return;
    const checkAll = (args: unknown[]): void => {
      if (name.startsWith("open") && !writes(args[1])) return;
      for (const index of form.names) check(args[index], form.follows);
    };
    owner[name] =
      owner === promises
        ? async (...args) => {
            checkAll(args);
            return Reflect.apply(original, owner, args);
          }
        : (...args) => {
            checkAll(args);
            return Reflect.apply(original, owner, args);
          };
  };
  const functions = target as unknown as Functions;
  const promises = target.promises as unknown as Functions;
  for (const [name, form] of Object.entries(TARGETS)) {
    wrap(functions, name, form);
    wrap(functions, `${name}Sync`, form);
    wrap(promises, name, form);
  }

  function writes(flags: unknown): boolean {
    if (typeof flags === "string") return !/^(r|rs|sr)$/.test(flags);
    const { O_APPEND, O_CREAT, O_RDWR, O_TRUNC, O_WRONLY } = target.constants;
    return (
      typeof flags === "number" &&
      (flags & (O_APPEND | O_CREAT | O_RDWR | O_TRUNC | O_WRONLY)) !== 0
    );
  }
}

/** The arguments of a function that name what it changes. */
interface ITarget {
  names: readonly number[];
  /** Whether it changes the file behind a link and not the link. */
  follows: boolean;
}

const file = (...names: number[]): ITarget => ({ names, follows: true });
const entry = (...names: number[]): ITarget => ({ names, follows: false });

/** Functions that change a name or what stands behind it. */
const TARGETS: Record<string, ITarget> = {
  appendFile: file(0),
  chmod: file(0),
  chown: file(0),
  copyFile: file(1),
  cp: file(1),
  lchmod: entry(0),
  lchown: entry(0),
  // A second name of a file opens it for writing, so both ends count.
  link: file(0, 1),
  lutimes: entry(0),
  mkdir: entry(0),
  mkdtemp: entry(0),
  mkdtempDisposable: entry(0),
  open: file(0),
  rename: entry(0, 1),
  rm: entry(0),
  rmdir: entry(0),
  symlink: entry(1),
  truncate: file(0),
  unlink: entry(0),
  utimes: file(0),
  writeFile: file(0),
};

/** More links in a row than any system follows. */
const MAX_LINKS = 40;
