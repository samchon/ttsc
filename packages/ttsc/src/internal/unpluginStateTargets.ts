import fs from "node:fs";
import path from "node:path";

import { unpluginState } from "./unpluginState";

/**
 * What the bundler adapters keep for a project, which `ttsc clean` removes: the
 * records and signals of its build hosts, and the compiles a restarted session
 * would adopt (samchon/ttsc#2688).
 *
 * Removing records and signals is safe. A host that finds a dependency of a
 * cached module missing runs the module again, and a signal created anew never
 * repeats an earlier text.
 *
 * The store of compiles belongs to the user, not to the project. Only the
 * manifests of this project are listed. Locks, unfinished writes and use markers
 * belong to processes that may live. The contents that the manifests named stay
 * for the next prune, which knows what other manifests name.
 *
 * A session that runs keeps the compile it holds in memory.
 *
 * @param projectRoot Root of the project to clean.
 * @param userDirectory Names the user's state directory.
 * @evidence contracts/common.md#principled-implementation Without a manifest no session can adopt a compile, so removal costs one compile and never serves a stale result.
 * @evidence contracts/common.md#clear-and-simple-design One list serves the command and the API; the names are the adapters' own and deletion safety stays with the cleanup transaction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Another project's files and a live process's files are never listed, and a linked state directory is not followed.
 * @evidence contracts/common.md#meaningful-documentation The prose states why each removal is safe, what stays and what a running session keeps.
 * @evidence contracts/portability.md#os-neutral-implementation Native joins and listings name the entries. A missing, linked or unreadable place has nothing to remove.
 * @evidence contracts/performance.md#efficient-algorithms One listing of the store, whose number of manifests its owner bounds.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A clean asks once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The list is the caller's and no handle is held.
 */
export function unpluginStateTargets(
  projectRoot: string,
  userDirectory: (
    projectRoot: string,
  ) => string = unpluginState.userDirectory,
): string[] {
  const targets = [unpluginState.hostDirectory(projectRoot)];
  try {
    const directory = userDirectory(projectRoot);
    if (!fs.lstatSync(directory).isDirectory()) return targets;
    targets.push(unpluginState.fallbackHostDirectory(directory, projectRoot));
    const store = path.join(directory, unpluginState.COMPILES);
    if (!fs.lstatSync(store).isDirectory()) return targets;
    const prefix = unpluginState.compilePrefix(projectRoot);
    for (const name of fs.readdirSync(store))
      if (name.startsWith(prefix) && name.endsWith(".json"))
        targets.push(path.join(store, name));
  } catch {
    // No session of this user has kept anything, or it cannot be read.
  }
  return targets;
}
