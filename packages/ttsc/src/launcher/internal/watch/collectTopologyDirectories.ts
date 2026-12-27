import path from "node:path";

import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import { isFilesystemPathIdentityWithin } from "../../../internal/pathIdentity/isFilesystemPathIdentityWithin";
import { WatchPaths } from "./WatchPaths";

/**
 * Index watched directories from each holder up to its project root. A holder
 * outside every project needs only its own watch.
 *
 * @param holders Distinct directories directly holding tracked files.
 * @param previous Resolved directory keys from the preceding membership.
 * @evidence contracts/common.md#principled-implementation Each holder contributes the walk to its matching project. A root alone cannot stand for its ancestors.
 * @evidence contracts/common.md#clear-and-simple-design One walk produces the watched locations and their lookup keys.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Both containment and path keys use the owning watch policy.
 * @evidence contracts/common.md#meaningful-documentation States the limits of the walk and the input populations.
 * @evidence contracts/portability.md#os-neutral-implementation Containment, lexical keys and parent traversal share the identity context's path grammar.
 * @evidence contracts/performance.md#efficient-algorithms Each holder searches the roots. Shared walks stop at the first previously walked key.
 * @evidence contracts/performance.md#reuse-equivalent-work A known spelling avoids a new path key query under an unchanged case policy.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only reached spellings enter the new maps. Departed directories leave no reference to a previous case policy.
 */
export function collectTopologyDirectories(
  holders: Iterable<string>,
  roots: readonly string[],
  identities: ProjectInputPathIdentityContext,
  previous?: ReadonlyMap<string, string>,
): { directories: Map<string, string>; keys: Map<string, string> } {
  const keys = new Map<string, string>();
  const directories = new Map<string, string>();
  const { dirname } = identities.platform === "win32" ? path.win32 : path.posix;
  const keyOf = (directory: string): string => {
    let key = keys.get(directory);
    if (key === undefined) {
      key =
        previous?.get(directory) ?? WatchPaths.pathKey(directory, identities);
      keys.set(directory, key);
    }
    return key;
  };
  const rootKeys = roots.map((root) => {
    const key = keyOf(root);
    directories.set(key, root);
    return key;
  });
  // A directory a walk reached already holds its whole walk to its root, so a
  // sibling's walk stops there instead of repeating it (#2013). Deduplicating
  // immediate parent directories first avoids repeating root checks for every
  // sibling file in the same directory (#2113). A preset root is not a walk:
  // a nested root does not hold the directories above it.
  const walked = new Set<string>();
  for (const directory of holders) {
    const holder = keyOf(directory);
    const matchedRoot = rootKeys.find((root) =>
      isFilesystemPathIdentityWithin(root, holder, identities.platform),
    );
    if (matchedRoot === undefined) {
      directories.set(holder, directory);
      continue;
    }
    let current = directory;
    while (true) {
      const key = keyOf(current);
      if (walked.has(key)) break;
      walked.add(key);
      directories.set(key, current);
      if (key === matchedRoot) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return { directories, keys };
}
