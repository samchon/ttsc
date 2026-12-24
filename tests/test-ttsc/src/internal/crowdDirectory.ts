import fs from "node:fs";
import path from "node:path";

/** The names that exist in memory only, by their directory. */
const crowds = new Map<string, { file: string; names: ReadonlySet<string> }>();
let restore: () => void = () => {};

/**
 * List more files beside a real one than anyone wants to create.
 *
 * A walk that gives up after a number of entries reads their names, kinds and
 * times, never their bytes. Creating and removing a thousand files for one such
 * answer was the largest cost of the watch suite on Windows. Here every further
 * file has the extension and the status of the real one, in each listing and
 * status `node:fs` gives through its module object, until the returned function
 * is called.
 *
 * @param file An existing file.
 * @param count How many files stand beside it.
 * @returns Takes them away again.
 */
export function crowdDirectory(file: string, count: number): () => void {
  const directory = path.dirname(path.resolve(file));
  const base = path.basename(file);
  const extension = base.slice(base.indexOf("."));
  if (crowds.size === 0) install();
  crowds.set(directory, {
    file,
    names: new Set(
      Array.from({ length: count }, (_, index) => `crowd${index}${extension}`),
    ),
  });
  return () => {
    if (crowds.delete(directory) && crowds.size === 0) restore();
  };
}

function install(): void {
  type Any = (...args: any[]) => any;
  const undo: (() => void)[] = [];
  const replace = (
    owner: object,
    names: readonly string[],
    wrap: (native: Any) => Any,
  ): void => {
    const operations = owner as Record<string, Any>;
    for (const name of names) {
      const native = operations[name]!;
      operations[name] = wrap(native.bind(owner));
      undo.push(() => (operations[name] = native));
    }
  };
  replace(fs, ["readdirSync"], (native) => (location, options) => {
    return listed(location, native(location, options));
  });
  replace(fs.promises, ["readdir"], (native) => async (location, options) => {
    return listed(location, await native(location, options));
  });
  for (const [owner, names] of [
    [fs, ["lstatSync", "statSync"]],
    [fs.promises, ["lstat", "stat"]],
  ] as const)
    replace(owner, names, (native) => (location, options) => {
      return native(standIn(location), options);
    });
  restore = () => {
    for (const each of undo) each();
  };
}

function listed(
  location: unknown,
  entries: (string | fs.Dirent)[],
): (string | fs.Dirent)[] {
  const crowd =
    typeof location === "string"
      ? crowds.get(path.resolve(location))
      : undefined;
  if (crowd === undefined) return entries;
  const base = path.basename(crowd.file);
  const real = entries.find(
    (entry) => (typeof entry === "string" ? entry : entry.name) === base,
  );
  if (real === undefined) return entries;
  return [
    ...entries,
    ...[...crowd.names].map((name) =>
      typeof real === "string"
        ? name
        : (Object.create(real, { name: { value: name } }) as fs.Dirent),
    ),
  ];
}

function standIn(location: unknown): unknown {
  if (typeof location !== "string") return location;
  const absolute = path.resolve(location);
  const crowd = crowds.get(path.dirname(absolute));
  return crowd?.names.has(path.basename(absolute)) === true
    ? crowd.file
    : location;
}
