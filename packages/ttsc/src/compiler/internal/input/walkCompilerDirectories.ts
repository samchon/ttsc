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
 * @param descends Whether the matcher enters a named child. The include planner
 *   also marks directories with path-specific rules below them. Omit when the
 *   pattern stays in `base`.
 * @param filesystem What lists a directory and names its physical path; the
 *   native one by default.
 * @param listings Optional shared directory readings for walks over the same
 *   filesystem in one synchronous pass. Discard before a later pass (#3399).
 * @returns Each directory with its entries, undefined when it cannot be listed,
 *   its linked children, its physical path, whether it was resolved directly,
 *   whether it returns to an ancestor and whether another walk listed it.
 * @evidence contracts/common.md#principled-implementation A walk ends where a listed directory is physically one it is already inside, which is the condition of an endless descent.
 * @evidence contracts/common.md#clear-and-simple-design One walk serves the recorded observations, the derived source root and the stored root lists.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only physical identity ends a branch. Sibling aliases share descent only when both subtrees have the same name-based rules.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a returning link answers, and the warning what an unended walk costs.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath names a directory whether a symbolic link or a junction leads to it, and a listing gives the name an entry physically has.
 * @evidence contracts/performance.md#efficient-algorithms One enumeration per directory and one comparison per directory above it. Only the base and links are resolved; any other entry lies in its parent's physical directory under its listed name.
 * @evidence contracts/performance.md#reuse-equivalent-work Each walk expands an unrestricted physical directory once, lists each alias and honors lexical exclusions independently. Walks of one pass share lexical listings.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the optional listing map for one pass. Pending branches and the set of expanded physical directories end with the generator.
 */
export function* walkCompilerDirectories(
  base: string,
  descends:
    | {
        (directory: string, name: string): boolean;
        readonly restricted?: ReadonlySet<string>;
      }
    | undefined,
  filesystem: Pick<
    typeof nativeCompilerInputFilesystem,
    "readdir" | "realpath" | "stat"
  > = nativeCompilerInputFilesystem,
  listings?: Map<string, Listing>,
): Generator<{
  directory: string;
  entries: ITtscCompilerTransformation.IInputObservation["accessibleEntries"];
  directoryLinks: string[];
  resolved: boolean;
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
  const expanded = new Set<string>();
  while (pending.length !== 0) {
    const { directory, above, known } = pending.pop()!;
    let listing = listings?.get(directory);
    const reused = listing !== undefined;
    if (listing === undefined) {
      const directoryLinks: string[] = [];
      const entries = listCompilerEntries(
        directory,
        filesystem,
        directoryLinks,
      );
      listing =
        entries === undefined
          ? { entries }
          : {
              entries,
              directoryLinks,
              physical: known ?? filesystem.realpath(directory),
            };
      listings?.set(directory, listing);
    }
    if (listing.entries === undefined) {
      yield {
        directory,
        entries: undefined,
        directoryLinks: [],
        resolved: false,
        physical: undefined,
        returns: false,
        reused,
      };
      continue;
    }
    const { entries, physical, directoryLinks } = listing;
    let returns = false;
    for (let outer = above; outer !== undefined && !returns; )
      if (outer.physical === physical) returns = true;
      else outer = outer.above;
    yield {
      directory,
      entries,
      directoryLinks,
      physical,
      resolved: known === undefined,
      returns,
      reused,
    };
    if (descends === undefined || returns) continue;
    if (descends.restricted?.has(directory) === false) {
      if (expanded.has(physical)) continue;
      expanded.add(physical);
    }
    // Push in reverse so the first lexical alias is expanded first.
    let link = directoryLinks.length - 1;
    for (let i = entries.directories.length - 1; i >= 0; i--) {
      const name = entries.directories[i]!;
      const linked = name === directoryLinks[link];
      if (linked) --link;
      if (descends(directory, name))
        pending.push({
          directory: path.join(directory, name),
          above: { physical, above },
          known: linked ? undefined : path.join(physical, name),
        });
    }
  }
}

/** Branch-independent results of a single directory enumeration (#3399). */
type Listing =
  | { entries: undefined }
  | {
      entries: NonNullable<
        ITtscCompilerTransformation.IInputObservation["accessibleEntries"]
      >;
      directoryLinks: string[];
      physical: string;
    };
