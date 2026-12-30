import path from "node:path";
import { pluginSourceProofStorage } from "ttsc/plugin-source";

import { hostToolDirectory } from "../bridge/hostToolDirectory";
import { realpath } from "./realpath";

/**
 * The directories ttsc itself writes into while a project's inputs are
 * observed, in each spelling an event can name them by: the source-build cache
 * that every plugin-source proof writes its clock reference, identities and
 * answers into (`pluginSourceProofStorage`), and the adapter's own record
 * directory (`hostToolDirectory`), which the watch bridge moves.
 *
 * None of it is a compiler input. An observer that heard those writes would
 * recheck every input, whose proofs write there again, and an idle session kept
 * a CPU core busy (samchon/ttsc#1952).
 *
 * The cache cannot be named while the project root is missing or its
 * installation is unsafe; a proof's store cannot open there either, so nothing
 * is written. The result says so (`complete`), and the observer asks again once
 * an event shows the root exists.
 *
 * @param projectRoot The project root the observer opened on.
 * @param env The environment that selects the cache.
 * @evidence contracts/common.md#principled-implementation Each directory is the one its writer resolves for this project, through the writer's own query, and an unresolvable cache is reported rather than guessed.
 * @evidence contracts/common.md#clear-and-simple-design The observer receives one list instead of the cache layout and the bridge's naming rule.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is created; a directory that does not exist yet is named lexically and gains its physical spelling at the next resolution.
 * @evidence contracts/common.md#meaningful-documentation The comment names both writers, why their writes are no input changes, the loop they caused and the unresolvable case.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpath adds the physical spelling an event under a linked installation can carry.
 * @evidence contracts/performance.md#efficient-algorithms One workspace-root walk, two directory names and at most two physical lookups per resolution.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The cache can move between opens.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned list is the caller's; nothing else is retained.
 */
export function ttscWriteDirectories(
  projectRoot: string,
  env: NodeJS.ProcessEnv = process.env,
): { directories: string[]; complete: boolean } {
  const named = [hostToolDirectory(projectRoot)];
  let complete = true;
  try {
    named.push(pluginSourceProofStorage(projectRoot, env));
  } catch {
    // No store opens below an unresolvable cache, so no proof writes there.
    complete = false;
  }
  const directories = new Set<string>();
  for (const directory of named) {
    directories.add(path.resolve(directory));
    // Without a physical path the directory is not written yet, and its lexical
    // spelling is the one an event can carry.
    const physical = realpath(directory);
    if (physical !== undefined) directories.add(physical);
  }
  return { directories: [...directories], complete };
}
