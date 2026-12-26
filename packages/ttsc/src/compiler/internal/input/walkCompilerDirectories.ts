import path from "node:path";

import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import { listCompilerEntries } from "./listCompilerEntries";
import { nativeCompilerInputFilesystem } from "./nativeCompilerInputFilesystem";

/**
 * List `base`, and every directory below it that `descends` lets the compiler's
 * matcher enter, following links as the compiler does.
 *
 * WARNING (samchon/ttsc#2473): a link can lead back to a directory above it.
 * The walk lists what such a link names and goes no deeper, as the compiler
 * enters each physical directory once. Without that end one link repeats the
 * tree until the system refuses the path, and two double it at every level.
 *
 * @param base The directory to start from.
 * @param descends Whether the matcher enters a named child; omitted when the
 *   pattern stays in `base`.
 * @param filesystem What lists a directory and names its physical path; the
 *   native one by default.
 * @param listings Optional shared directory readings for walks over the same
 *   filesystem in one synchronous pass. Discard before a later pass (#3399).
 * @returns Each directory with its entries, undefined when it cannot be listed,
 *   its physical path, whether it returns to an ancestor and whether the
 *   listing came from another walk.
 * @evidence contracts/common.md#principled-implementation A walk ends where a listed directory is physically one it is already inside, which is the condition of an endless descent.
 * @evidence contracts/common.md#clear-and-simple-design One walk serves the recorded observations, the derived source root and the stored root lists.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No depth is guessed: only physical identity ends a branch, and its listing is still answered.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a returning link answers, and the warning what an unended walk costs.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath names a directory whether a symbolic link or a junction leads to it, and a listing gives the name an entry physically has.
 * @evidence contracts/performance.md#efficient-algorithms One enumeration per directory and one comparison per directory above it. Only the base and links are resolved; any other entry lies in its parent's physical directory under its listed name.
 * @evidence contracts/performance.md#reuse-equivalent-work Walks of one pass share entries by lexical directory. Each walk checks its own ancestors and descent rules.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the optional map of directory names and entries for one pass. Pending branches end with the generator.
 */
export function* walkCompilerDirectories(
  base: string,
  descends: ((directory: string, name: string) => boolean) | undefined,
  filesystem: Pick<
    typeof nativeCompilerInputFilesystem,
    "readdir" | "realpath" | "stat"
  > = nativeCompilerInputFilesystem,
  listings?: Map<string, Listing>,
): Generator<{
  directory: string;
  entries: ITtscCompilerTransformation.IInputObservation["accessibleEntries"];
  physical: string | undefined;
  returns: boolean;
  reused: boolean;
}> {
  interface IAbove {
    physical: string;
    above: IAbove | undefined;
  }
  const pending: {
    directory: string;
    above: IAbove | undefined;
    /** Its physical path, unless a link may lead to it. */
    known: string | undefined;
  }[] = [{ directory: base, above: undefined, known: undefined }];
  while (pending.length !== 0) {
    const { directory, above, known } = pending.pop()!;
    let listing = listings?.get(directory);
    const reused = listing !== undefined;
    if (listing === undefined) {
      const own = new Set<string>();
      const entries = listCompilerEntries(directory, {
        readdir: (location) => {
          const listed = filesystem.readdir(location);
          for (const entry of listed)
            if (entry.isDirectory()) own.add(entry.name);
          return listed;
        },
        stat: filesystem.stat,
      });
      listing =
        entries === undefined
          ? { entries }
          : { entries, own, physical: known ?? filesystem.realpath(directory) };
      listings?.set(directory, listing);
    }
    if (listing.entries === undefined) {
      yield {
        directory,
        entries: undefined,
        physical: undefined,
        returns: false,
        reused,
      };
      continue;
    }
    const { entries, physical, own } = listing;
    let returns = false;
    for (let outer = above; outer !== undefined && !returns; )
      if (outer.physical === physical) returns = true;
      else outer = outer.above;
    yield { directory, entries, physical, returns, reused };
    if (descends === undefined || returns) continue;
    for (const name of entries.directories)
      if (descends(directory, name))
        pending.push({
          directory: path.join(directory, name),
          above: { physical, above },
          known: own.has(name) ? path.join(physical, name) : undefined,
        });
  }
}

/** Branch-independent results of a single directory enumeration (#3399). */
type Listing =
  | { entries: undefined }
  | {
      entries: NonNullable<
        ITtscCompilerTransformation.IInputObservation["accessibleEntries"]
      >;
      own: ReadonlySet<string>;
      physical: string;
    };
