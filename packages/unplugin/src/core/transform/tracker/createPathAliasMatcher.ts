import path from "node:path";
import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { pathIdentityKey } from "../filesystem/pathIdentityKey";

/**
 * Create the test whether an event path can be another name of a known path.
 *
 * One file can have several names: file systems fold case, normalize Unicode
 * and keep short names. The real path does not always tell. A path recorded
 * while it was missing keeps the spelling it was asked by, and some file
 * systems return the spelling they were given instead of the stored one. An
 * identity key that differs from every known key therefore proves nothing.
 *
 * The test goes through the event path below `root`, name by name. It compares
 * each name with the known names of the same directory that could be the same
 * entry, and asks the file system whether both lead to one object:
 *
 * - Two different objects are no aliases.
 * - An unreadable name, or a file system without file ids, leaves the question
 *   open, so the test answers true.
 * - So does a pair of which both names are gone.
 *
 * The directories above `root` are the same for all events and are not
 * compared. Windows also accepts short names without a tilde. Its real path
 * expands every short name, so such an event already carries the identity of
 * its file.
 *
 * @param known Identity keys of the known paths, read at the first question.
 * @evidence contracts/common.md#principled-implementation
 *   Device and file id decide whether two names are one object. The spelling
 *   only selects the pairs to ask about, and every doubt answers true.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One factory returns one predicate, which both mutation trackers use for
 *   the same question.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   No operating system name and no case table decides an equality. A failed
 *   read is never taken for a different object.
 * @evidence contracts/common.md#meaningful-documentation
 *   The paragraphs state why a key is not enough, what is compared and which
 *   answers stay open.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   The supplied file system answers every pair. Case folding, normalization
 *   and short names are therefore judged by the volume that applies them.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A question looks up each name of the event path in a map and reads only the
 *   names that can match, usually none. A name shaped like a short name reads
 *   every known name of its directory.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The index of known names is built once and serves all later questions. The
 *   object of an event name is read once for all of its candidates, and never
 *   kept, because the next event can follow a change.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The index holds each known name and ancestor name once and lives as long
 *   as the returned predicate. No file or watch is opened.
 */
export function createPathAliasMatcher(
  known: () => Iterable<string>,
  identities: FilesystemPathIdentityContext,
  filesystem: TtscTransformFilesystemOperations,
): (changed: string, root: string) => boolean {
  const paths = identities.platform === "win32" ? path.win32 : path.posix;
  let directories: Map<string, KnownNames> | undefined;
  return (changed, root) => {
    directories ??= indexNames(known(), paths);
    const top = paths.resolve(root);
    let entry = paths.resolve(changed);
    while (entry !== top) {
      const parent = paths.dirname(entry);
      if (parent === entry) break;
      const names = directories.get(pathIdentityKey(parent, identities));
      if (names !== undefined) {
        const name = paths.basename(entry);
        let object: string | null | undefined;
        let read = false;
        for (const candidate of possibleAliases(names, name)) {
          // The same name is no alias. Its own rule has judged it already.
          if (candidate === name) continue;
          if (!read) {
            object = objectIdentity(entry, filesystem);
            read = true;
          }
          const other = objectIdentity(
            paths.join(parent, candidate),
            filesystem,
          );
          if (object === undefined || other === undefined || object === other)
            return true;
        }
      }
      entry = parent;
    }
    return false;
  };
}

/** The known names of one directory. */
interface KnownNames {
  /** Every name. */
  all: Set<string>;

  /** The names by {@link comparableName}. */
  comparable: Map<string, string[]>;

  /** The names that can be the short name of any other. */
  short: string[];
}

/**
 * A name shaped like a generated short name: a tilde and a letter or digit.
 * Windows and VFAT count with digits, and Samba also uses letters.
 */
const SHORT_NAME = /~[0-9a-z]/i;

/** Index each known path and all of its ancestors by their directories. */
function indexNames(
  known: Iterable<string>,
  paths: typeof path.posix,
): Map<string, KnownNames> {
  const directories = new Map<string, KnownNames>();
  const seen = new Set<string>();
  for (const key of known) {
    for (let child = key; !seen.has(child); child = paths.dirname(child)) {
      seen.add(child);
      const parent = paths.dirname(child);
      if (parent === child) break;
      let names = directories.get(parent);
      if (names === undefined) {
        names = { all: new Set(), comparable: new Map(), short: [] };
        directories.set(parent, names);
      }
      const name = paths.basename(child);
      names.all.add(name);
      if (SHORT_NAME.test(name)) names.short.push(name);
      const comparable = comparableName(name);
      const group = names.comparable.get(comparable);
      if (group === undefined) names.comparable.set(comparable, [name]);
      else group.push(name);
    }
  }
  return directories;
}

/** The known names that a file system could treat as `name`. */
function possibleAliases(names: KnownNames, name: string): Iterable<string> {
  if (SHORT_NAME.test(name)) return names.all;
  const comparable = names.comparable.get(comparableName(name)) ?? [];
  return names.short.length === 0
    ? comparable
    : new Set([...comparable, ...names.short]);
}

/**
 * The ASCII letters that remain of a name after compatibility decomposition and
 * full case folding.
 *
 * Names that any case folding or normalization makes equal agree here, such as
 * the Kelvin sign and `k`, or `ß` and `ss`. Different names can agree as well,
 * so an agreement only selects a pair for the file system to judge.
 */
function comparableName(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .toUpperCase()
    .replace(/[^\x00-\x7f]/g, "");
}

/**
 * The device and file id of a name, `null` when nothing has the name, or
 * `undefined` when the file system does not tell.
 */
function objectIdentity(
  location: string,
  filesystem: TtscTransformFilesystemOperations,
): string | null | undefined {
  try {
    const stats = filesystem.lstat(location);
    return stats.ino === 0n ? undefined : `${stats.dev}:${stats.ino}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : undefined;
  }
}
