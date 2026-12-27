import type fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";

/** What a volume of {@link createAliasingVolume} is like. */
export interface IAliasingVolumeProps {
  /** Lists of names that lead to one entry of a folder. */
  aliases?: readonly (readonly string[])[];

  /** Whether the volume tells ASCII case apart. Defaults to true. */
  caseSensitive?: boolean;

  /** Whether an entry has a file id. Defaults to true. */
  ids?: boolean;

  /** The real path of an entry: its stored name, or the name asked by. */
  realpath: "asked" | "stored";
}

/**
 * Create a volume in memory whose entries answer to several names.
 *
 * No system offers every kind of alias, so the names are listed instead of
 * computed. Paths are POSIX paths, and `/` always exists.
 */
export function createAliasingVolume(props: IAliasingVolumeProps) {
  const root: IEntry = { children: new Map(), id: 1n, name: "" };
  const refused = new Set<string>();
  let ids = root.id;
  const child = (parent: IEntry, name: string): IEntry | undefined =>
    parent.children?.get(name) ??
    [...(parent.children?.values() ?? [])].find((entry) =>
      props.aliases?.some(
        (names) => names.includes(name) && names.includes(entry.name),
      ),
    );
  const find = (location: string): { entry: IEntry; stored: string } => {
    if (refused.has(location)) throw failure("EACCES", location);
    let entry = root;
    let stored = "/";
    for (const name of location.split("/").filter(Boolean)) {
      const next = child(entry, name);
      if (next === undefined) throw failure("ENOENT", location);
      entry = next;
      stored = path.posix.join(stored, entry.name);
    }
    return { entry, stored };
  };
  const stat = (location: string): fs.BigIntStats => {
    const { entry } = find(location);
    const directory = entry.children !== undefined;
    return {
      dev: 1n,
      ino: props.ids === false ? 0n : entry.id,
      isDirectory: () => directory,
      isFile: () => !directory,
      isSymbolicLink: () => false,
      nlink: 1n,
    } as fs.BigIntStats;
  };
  let notify: ((event: string, filename: string | null) => void) | undefined;
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    caseSensitive: () => props.caseSensitive !== false,
    exists: (location) => {
      try {
        find(location);
        return true;
      } catch {
        return false;
      }
    },
    lstat: stat,
    platform: "linux",
    readdir: (location) =>
      [...(find(location).entry.children?.values() ?? [])].map(
        (entry) => ({ name: entry.name }) as fs.Dirent,
      ),
    realpath: (location) => {
      const { stored } = find(location);
      return props.realpath === "stored" ? stored : location;
    },
    stat: (location) => stat(location) as unknown as fs.Stats,
    statBigInt: stat,
    watch: (_directory, listener) => {
      notify = listener;
      return { close: () => undefined };
    },
  };
  return {
    filesystem,

    /** Tell the last opened watch about an entry. */
    hear: (event: string, filename: string): void => {
      if (notify === undefined) throw new Error("No watch is open");
      notify(event, filename);
    },

    /** Refuse to read a path from now on. */
    refuse: (location: string): void => {
      refused.add(location);
    },

    /** Remove a file by its stored name. */
    remove: (location: string): void => {
      const parent = find(path.posix.dirname(location)).entry;
      parent.children?.delete(path.posix.basename(location));
    },

    /** Store a file and the folders above it. */
    write: (location: string): void => {
      const names = location.split("/").filter(Boolean);
      let entry = root;
      names.forEach((name, index) => {
        let next = entry.children!.get(name);
        if (next === undefined) {
          next = {
            ...(index === names.length - 1 ? {} : { children: new Map() }),
            id: ++ids,
            name,
          };
          entry.children!.set(name, next);
        }
        entry = next;
      });
    },
  };
}

/** One stored entry. Only a folder has children. */
interface IEntry {
  children?: Map<string, IEntry>;
  id: bigint;
  name: string;
}

/** The error that a file system reports for a path. */
function failure(code: string, location: string): Error {
  return Object.assign(new Error(`${code}: ${location}`), { code });
}
