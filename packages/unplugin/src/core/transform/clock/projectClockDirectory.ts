import fs from "node:fs";
import path from "node:path";
import { ProcessIdentity } from "ttsc/internal/process";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { sweepAbandonedWatchProbes } from "../tracker/broker/sweepAbandonedWatchProbes";
import { BoundedMap } from "../utils/BoundedMap";
import { ExitRemoval } from "../utils/ExitRemoval";
import { ClockProbe } from "./ClockProbe";

/**
 * This process's clock probe directory on the project's own device, or
 * `undefined` when no installation can hold one (samchon/ttsc#1972).
 *
 * It lies in the installation's private directory
 * (`systemTempOutsideProject.installationTemp`), the one place inside a project
 * ttsc may write: walks and watchers skip `node_modules`, and
 * `ClockProbe.isPath` passes over what a recursive watch reports there. A
 * project on the temporary directory's device never needs it.
 *
 * The directory is named for the process (`ProcessIdentity.name`), because the
 * installation can lie on a volume that several process tables share
 * (samchon/ttsc#2521), and `ExitRemoval` removes it with the process. A killed
 * process leaves its own behind, so the first use in an installation removes
 * those of dead processes.
 *
 * @evidence contracts/common.md#principled-implementation The private installation directory shares the project's device and is excluded from project discovery, so a probe there can stamp that device without becoming an input.
 * @evidence contracts/common.md#clear-and-simple-design Selection and naming of the directory have one owner; `ExitRemoval` owns its end, and minting stays with the reference writer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused or unwritable installation yields no directory, and no other project location is tried.
 * @evidence contracts/common.md#meaningful-documentation The comment states where the directory lies, when it is needed and who removes it.
 * @evidence contracts/portability.md#os-neutral-implementation The installation owner qualifies native components; no drive or platform name is inspected.
 * @evidence contracts/performance.md#efficient-algorithms The first call per root resolves the installation and lists one directory; later calls cost one mkdir attempt.
 * @evidence contracts/performance.md#reuse-equivalent-work The resolved directory serves every later mint of that root, and a removed one is created again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains at most 64 least-recently-used project-root memo entries via BoundedMap plus one registered exit removal per directory; removal at exit is best effort.
 */
export function projectClockDirectory(
  /** Project whose installation holds the directory. */
  projectRoot: string,
): string | undefined {
  let directory = BoundedMap.touch(DIRECTORIES, projectRoot);
  try {
    if (directory === undefined) {
      const parent = systemTempOutsideProject.installationTemp(projectRoot);
      if (parent === undefined) return undefined;
      sweepAbandonedWatchProbes(parent, ClockProbe.DIRECTORY_PREFIX);
      directory = path.join(
        parent,
        `${ClockProbe.DIRECTORY_PREFIX}${ProcessIdentity.name()}`,
      );
      BoundedMap.set(DIRECTORIES, projectRoot, directory, MAX_DIRECTORIES);
      ExitRemoval.register(directory);
    }
    fs.mkdirSync(directory, { mode: 0o700, recursive: true });
    return directory;
  } catch {
    DIRECTORIES.delete(projectRoot);
    return undefined;
  }
}

const MAX_DIRECTORIES = 64;
const DIRECTORIES = new Map<string, string>();
