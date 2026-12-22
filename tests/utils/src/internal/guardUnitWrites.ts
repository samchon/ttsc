import type fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Refuse every write below the protected folders, except in the open ones.
 *
 * A case writes only into its temporary folder. A file it leaves in the
 * checkout or in the user's home changes the next case, the next run or the
 * user's own work. The spelled path decides; a link in the temporary folder
 * that leads out of it is not followed.
 *
 * @param target Module object whose functions are replaced, with its promises.
 * @param places Absolute folders that are protected, those open in them, and
 *   the beginnings of names that are open too, for a folder named at random.
 * @param refuse Records the refused deed and throws.
 * @evidence contracts/common.md#principled-implementation Every public function of fs that creates, changes or removes a name is wrapped at the argument that names its target, and open is judged by its flags, which also covers write streams.
 * @evidence contracts/common.md#clear-and-simple-design One table names the functions and arguments, and one check serves the synchronous, callback and promise forms.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The original function runs with its own arguments and receiver whenever the write is allowed; a refused one never reaches the disk.
 * @evidence contracts/common.md#meaningful-documentation States why the folders are protected and that links are not followed.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and separators decide containment. Case is ignored everywhere, so a respelled folder stays protected on Windows and macOS.
 * @evidence contracts/performance.md#efficient-algorithms A write costs one path resolution and a prefix comparison per folder.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every write is judged by its own path.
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
  const normalize = (location: string): string =>
    path.resolve(location).toLowerCase();
  const guarded = places.guarded.map(normalize);
  const open = places.open.map(normalize);
  const prefixes = places.prefixes.map(normalize);
  const check = (location: unknown): void => {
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
    const normalized = normalize(file);
    const lies = (folder: string): boolean =>
      normalized === folder || normalized.startsWith(folder + path.sep);
    if (
      guarded.some(lies) &&
      !open.some(lies) &&
      !prefixes.some((prefix) => normalized.startsWith(prefix))
    )
      refuse(`write ${path.resolve(file)}`);
  };
  type Functions = Record<string, (...args: unknown[]) => unknown>;
  const wrap = (owner: Functions, name: string, indices: number[]): void => {
    const original = owner[name];
    if (typeof original !== "function") return;
    const checkAll = (args: unknown[]): void => {
      if (name.startsWith("open") && !writes(args[1])) return;
      for (const index of indices) check(args[index]);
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
  for (const [name, ...indices] of TARGETS) {
    wrap(functions, name, indices);
    wrap(functions, `${name}Sync`, indices);
    wrap(promises, name, indices);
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

/** Functions that change a name, with the arguments that name it. */
const TARGETS: readonly [name: string, ...indices: number[]][] = [
  ["appendFile", 0],
  ["chmod", 0],
  ["chown", 0],
  ["copyFile", 1],
  ["cp", 1],
  ["lchown", 0],
  ["link", 1],
  ["lutimes", 0],
  ["mkdir", 0],
  ["mkdtemp", 0],
  ["open", 0],
  ["rename", 0, 1],
  ["rm", 0],
  ["rmdir", 0],
  ["symlink", 1],
  ["truncate", 0],
  ["unlink", 0],
  ["utimes", 0],
  ["writeFile", 0],
];
