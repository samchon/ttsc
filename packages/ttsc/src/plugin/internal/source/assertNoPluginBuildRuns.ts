import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../internal/LockHolder";
import { ProcessIdentity } from "../../../system/process/ProcessIdentity";
import { PluginBuildLockOwner } from "./PluginBuildLockOwner";
import { PluginBuildLockProtocol } from "./PluginBuildLockProtocol";

/**
 * Refuse to clean `directory` while a process of this machine builds a plugin
 * anywhere in it.
 *
 * The whole tree is removed, so the whole tree is searched: a caller may name a
 * folder that only contains the cache root of the build. Like the removal, the
 * search does not go through a link, except where `plugins` itself is one.
 *
 * The build would lose its output folder and its Go cache, and fail with an
 * error that names neither the clean nor the cause. A process that ended does
 * not count, whatever it left. One in another container or on another host
 * cannot be asked, and a killed one would refuse every clean for good, so the
 * caller has to stop those builds itself.
 *
 * @param directory The directory a clean is about to remove with all it holds.
 * @evidence contracts/common.md#principled-implementation Every plugin build holds the lock of its key while it reads and writes the cache, so the living holder of a key is the running build.
 * @evidence contracts/common.md#clear-and-simple-design One walk finds the locks, and the shared holder check judges each.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the kernel's answer ends a holder of this machine; no age or missing sign does.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a clean would break, whose locks count and what remains with the caller.
 * @evidence contracts/portability.md#os-neutral-implementation The shared process identity and holder file carry the platform differences.
 * @evidence contracts/performance.md#efficient-algorithms One listing for each directory the removal would list as well, and one record for each key that is taken. The inside of a lock is not listed.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Whether a build runs is a current fact and is read for each clean.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The check takes no lock, registers no observer and keeps no handle.
 */
export function assertNoPluginBuildRuns(directory: string): void {
  const plugins = path.join(directory, "plugins");
  const pending = [directory];
  while (pending.length !== 0) {
    const parent = pending.pop()!;
    for (const entry of entries(parent)) {
      const lockDir = path.join(parent, entry.name);
      if (
        !entry.isDirectory() &&
        !(entry.isSymbolicLink() && lockDir === plugins)
      )
        continue;
      if (!entry.name.endsWith(".lock.v3")) {
        pending.push(lockDir);
        continue;
      }
      const owner = PluginBuildLockOwner.read(
        path.join(
          lockDir,
          PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CURRENT_DIR,
        ),
      );
      if (
        owner?.generation === undefined ||
        ProcessIdentity.observe(owner).result === "remote" ||
        LockHolder.ended({
          lockDir,
          generation: owner.generation,
          owner,
          traces: [],
        }) !== undefined
      )
        continue;
      throw new Error(
        `ttsc: refusing to clean cache directory ${JSON.stringify(directory)} because ${PluginBuildLockOwner.describe(owner)} is building a plugin in it; wait for that build or stop it`,
      );
    }
  }
}

/** The entries of a directory, none when it cannot be listed. */
function entries(directory: string): fs.Dirent[] {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
}
