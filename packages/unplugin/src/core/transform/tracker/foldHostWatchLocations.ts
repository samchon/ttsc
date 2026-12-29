import path from "node:path";
import type { FilesystemPathIdentityContext } from "ttsc/path-identity";

import type { TtscProjectSpellings } from "../filesystem/TtscProjectSpellings";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { pathIdentityKey } from "../filesystem/pathIdentityKey";
import { coveringWatchRoot } from "./coveringWatchRoot";

/**
 * One candidate directory watch entry accumulated before opening native
 * watches.
 *
 * @evidence contracts/common.md#principled-implementation Captures physical directory path, optional name filter, recursion mode, and alias flag for host input watches.
 * @evidence contracts/common.md#clear-and-simple-design Minimal descriptor shared between tracker construction and package-root folding.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure data interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation Field comments state exact meaning of `names` and `aliased`.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure interface carrying native directory paths.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface with no caching behavior.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; tracker construction owns instances.
 */
export interface HostWatchLocation {
  directory: string;

  /** Entry names the watch reports, or every entry when absent. */
  names?: Set<string>;
  recursive?: boolean;

  /** Some input reaches this directory through another spelling. */
  aliased?: true;
}

/**
 * Fold sibling package directories onto their shared package or install root
 * when the distinct directory count exceeds `maxScopes` (samchon/ttsc#2331).
 *
 * A directory reached through a link keeps its own watch so location identity
 * checks can detect retargets. Only covering roots shared by at least two
 * unaliased locations are folded; intermediate directories are recorded in
 * `internalDirectories` for directory-level backends.
 *
 * @evidence contracts/common.md#principled-implementation Groups unaliased directories by `coveringWatchRoot` and replaces groups of size >= 2 with one recursive watch on the covering root while recording intermediate directories.
 * @evidence contracts/common.md#clear-and-simple-design Isolates package-root folding from tracker event classification and subscription setup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Aliased directories and the project root itself are never folded away, and singleton roots stay unwidened.
 * @evidence contracts/common.md#meaningful-documentation Explains folding threshold, alias exclusion, and directory-level backend admission.
 * @evidence contracts/portability.md#os-neutral-implementation Uses the filesystem's path dialect and `pathIdentityKey` without OS-specific folder assumptions.
 * @evidence contracts/performance.md#efficient-algorithms Single pass over `locationsByDirectory` reusing a shared package-root memo, followed by one pass over folded groups.
 * @evidence contracts/performance.md#reuse-equivalent-work Shares `packages` probe results across sibling locations during one fold.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Mutates caller-owned maps in place and retains no state.
 */
export function foldHostWatchLocations(props: {
  filesystem: TtscTransformFilesystemOperations;
  identities: FilesystemPathIdentityContext;
  internal: TtscProjectSpellings | undefined;
  internalDirectories: Set<string>;
  locationsByDirectory: Map<string, HostWatchLocation>;
  paths: typeof path.posix | typeof path.win32;
}): void {
  const {
    filesystem,
    identities,
    internal,
    internalDirectories,
    locationsByDirectory,
    paths,
  } = props;
  const packages = new Map<string, boolean>();
  const folded = new Map<string, { key: string; directory: string }[]>();
  for (const [key, location] of locationsByDirectory) {
    if (location.aliased === true || location.directory === internal?.physical)
      continue;
    const covering = coveringWatchRoot(
      location.directory,
      internal?.physical,
      packages,
      filesystem,
    );
    if (covering === undefined) continue;
    const members = folded.get(covering) ?? [];
    members.push({ key, directory: location.directory });
    folded.set(covering, members);
  }
  for (const [covering, members] of folded) {
    if (members.length < 2) continue;
    for (const member of members) {
      locationsByDirectory.delete(member.key);
      for (
        let directory = member.directory;
        directory !== covering;
        directory = paths.dirname(directory)
      )
        internalDirectories.add(pathIdentityKey(directory, identities));
    }
    locationsByDirectory.set(pathIdentityKey(covering, identities), {
      directory: covering,
      recursive: true,
    });
  }
}
