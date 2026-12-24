import fs from "node:fs";
import path from "node:path";
import { filesystemPathIdentityKey } from "ttsc/path-identity";

import type { TtscProjectTreeDiscoveryFilesystem } from "./TtscProjectTreeDiscoveryFilesystem";
import { isIgnoredProjectDirectory } from "./isIgnoredProjectDirectory";
import { projectDirectoryIdentity } from "./projectDirectoryIdentity";

const HOST_PROJECT_TREE_DISCOVERY_FILESYSTEM: TtscProjectTreeDiscoveryFilesystem =
  Object.freeze({
    readdir: (location: string) =>
      fs.readdirSync(location, { withFileTypes: true }),
    realpath: fs.realpathSync.native,
    stat: fs.statSync,
  });

/**
 * Find every regular `tsconfig.json` below one project root.
 *
 * The traversal retains lexical project spellings while following child
 * directory links and junctions. A physical ancestor set cuts cycles without
 * collapsing two independent aliases of the same project. An incomplete
 * traversal is reported rather than returned as a complete project map, so a
 * cache-key caller can refuse reuse.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Each lexical directory contributes its config predicate. Physical ancestor
 *   identities cut cycles within a branch while independent link aliases keep
 *   their lexical projects. Unproven linked ancestry marks traversal incomplete.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Entry and exit frames on one stack maintain active physical ancestry.
 *   Identity and ignored-directory helpers own their policies; traversal owns
 *   completeness and lexical output.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   The filesystem view supplies native stat, directory entries and realpath.
 *   Links and junctions use observed target kinds and physical spelling;
 *   unresolved link identity marks incompleteness instead of guessing OS case.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Only package, VCS and host-cache directories are intentionally omitted;
 *   unreadable state cannot masquerade as a complete empty project map.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Documentation explains lexical aliases, physical cycle guards and the
 *   incomplete result, with reasons separated from the callback contract.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The returned map transfers to the caller. Pending frames and active
 *   ancestry are temporary computation state, with no retained native handle.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Each reached lexical directory is enumerated once; a shared ancestor Set
 *   gives constant-time cycle checks without copying ancestry at every child.
 *   Entry/exit frames keep only active ancestry, and final sorting costs
 *   O(c log c) text comparisons for c candidates and a separate file sort.
 *   Native directory listings, entry-name joins, candidate stat and optional
 *   realpath/link-target stat contribute their entry/path/native costs. Pending
 *   sibling frames and returned arrays grow with reached lexical populations;
 *   aliases may enumerate one physical subtree at multiple lexical addresses.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   This traversal observes one current project tree; cross-call reuse and
 *   proof of continued validity belong to its cache-key caller.
 */
export function findProjectTsconfigs(
  root: string,
  filesystem: TtscProjectTreeDiscoveryFilesystem = HOST_PROJECT_TREE_DISCOVERY_FILESYSTEM,
): { candidates: string[]; complete: boolean; files: string[] } {
  const paths =
    filesystem.platform === undefined
      ? path
      : filesystem.platform === "win32"
        ? path.win32
        : path.posix;
  type PendingDirectory = {
    directory: string;
    exiting?: boolean;
    identity: string;
    physicalAncestorsComplete: boolean;
  };
  const rootDirectory = paths.resolve(root);
  const rootIdentity = projectDirectoryIdentity(
    rootDirectory,
    filesystem,
    paths,
  );
  const pending: PendingDirectory[] = [
    {
      directory: rootDirectory,
      identity:
        rootIdentity ??
        filesystemPathIdentityKey(rootDirectory, filesystem.platform),
      physicalAncestorsComplete:
        filesystem.realpath === undefined || rootIdentity !== undefined,
    },
  ];
  const candidates: string[] = [];
  const files: string[] = [];
  const ancestors = new Set<string>();
  let complete =
    filesystem.realpath === undefined || rootIdentity !== undefined;
  while (pending.length !== 0) {
    const current = pending.pop()!;
    if (current.exiting) {
      ancestors.delete(current.identity);
      continue;
    }
    if (ancestors.has(current.identity)) continue;
    ancestors.add(current.identity);
    pending.push({ ...current, exiting: true });
    const directory = current.directory;
    let entries: readonly (Pick<fs.Dirent, "isDirectory" | "name"> &
      Partial<Pick<fs.Dirent, "isSymbolicLink">>)[];
    try {
      entries = filesystem.readdir(directory);
    } catch {
      complete = false;
      continue;
    }
    for (const entry of entries) {
      if (isIgnoredProjectDirectory(entry.name)) continue;
      const child = paths.join(directory, entry.name);
      const linked = entry.isSymbolicLink?.() === true;
      let directoryEntry = entry.isDirectory();
      if (!directoryEntry && linked) {
        try {
          directoryEntry = filesystem.stat(child).isDirectory?.() === true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ENOENT" && code !== "ENOTDIR") complete = false;
          continue;
        }
      }
      if (!directoryEntry) continue;
      const identity = projectDirectoryIdentity(child, filesystem, paths);
      const physicalAncestorsComplete =
        current.physicalAncestorsComplete &&
        (filesystem.realpath === undefined || identity !== undefined);
      if (filesystem.realpath !== undefined && identity === undefined) {
        complete = false;
      }
      if (linked && (identity === undefined || !physicalAncestorsComplete)) {
        complete = false;
        continue;
      }
      const stableIdentity =
        identity ?? filesystemPathIdentityKey(child, filesystem.platform);
      if (ancestors.has(stableIdentity)) continue;
      pending.push({
        directory: child,
        identity: stableIdentity,
        physicalAncestorsComplete,
      });
    }
    const candidate = paths.join(directory, "tsconfig.json");
    candidates.push(candidate);
    try {
      if (filesystem.stat(candidate).isFile()) {
        files.push(candidate);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        complete = false;
      }
    }
  }
  candidates.sort();
  files.sort();
  return { candidates, complete, files };
}
