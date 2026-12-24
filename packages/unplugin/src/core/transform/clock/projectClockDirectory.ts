import fs from "node:fs";
import path from "node:path";
import { isMainThread } from "node:worker_threads";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { sweepAbandonedWatchProbes } from "../tracker/broker/sweepAbandonedWatchProbes";
import { ProcessOwner } from "../utils/ProcessOwner";

/**
 * This process's clock probe directory on the project's own device, or
 * `undefined` when no installation can hold one (samchon/ttsc#1972).
 *
 * It lies in the installation's private directory
 * (`systemTempOutsideProject.installationTemp`), the one place inside a project
 * ttsc may write: walks and watchers skip `node_modules`, and
 * `isClockProbePath` passes over what a recursive watch reports there. A
 * project on the temporary directory's device never needs it.
 *
 * The directory is named for the process (`ProcessOwner.name`), because the
 * installation can lie on a volume that several process tables share
 * (samchon/ttsc#2521), and removed at the main thread's exit. A killed process
 * leaves its own behind, so the first use in an installation removes those of
 * dead processes.
 *
 * @evidence contracts/common.md#principled-implementation The private installation directory shares the project's device and is excluded from project discovery, so a probe there can stamp that device without becoming an input.
 * @evidence contracts/common.md#clear-and-simple-design Selection, naming and removal of the directory have one owner; minting stays with the reference writer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refused or unwritable installation yields no directory, and no other project location is tried.
 * @evidence contracts/common.md#meaningful-documentation The comment states where the directory lies, when it is needed and who removes it.
 * @evidence contracts/portability.md#os-neutral-implementation The installation owner qualifies native components; no drive or platform name is inspected.
 * @evidence contracts/performance.md#efficient-algorithms The first call per root resolves the installation and lists one directory; later calls cost one mkdir attempt.
 * @evidence contracts/performance.md#reuse-equivalent-work The resolved directory serves every later mint of that root, and a removed one is created again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One memo entry per project root and one exit listener per process; removal at exit is best effort.
 */
export function projectClockDirectory(
  /** Project whose installation holds the directory. */
  projectRoot: string,
): string | undefined {
  let directory = DIRECTORIES.get(projectRoot);
  try {
    if (directory === undefined) {
      const parent = systemTempOutsideProject.installationTemp(projectRoot);
      if (parent === undefined) return undefined;
      sweepAbandonedWatchProbes(parent, CLOCK_DIRECTORY_PREFIX);
      directory = path.join(
        parent,
        `${CLOCK_DIRECTORY_PREFIX}${ProcessOwner.name()}`,
      );
      DIRECTORIES.set(projectRoot, directory);
      if (isMainThread && !exitCleanupRegistered) {
        exitCleanupRegistered = true;
        process.once("exit", () => {
          for (const owned of DIRECTORIES.values())
            try {
              fs.rmSync(owned, { force: true, recursive: true });
            } catch {
              // The next process to use this installation removes it.
            }
        });
      }
    }
    fs.mkdirSync(directory, { mode: 0o700, recursive: true });
    return directory;
  } catch {
    DIRECTORIES.delete(projectRoot);
    return undefined;
  }
}

const DIRECTORIES = new Map<string, string>();

/** Whether the main thread already removes the directories on exit. */
let exitCleanupRegistered = false;

const CLOCK_DIRECTORY_PREFIX = "ttsc-clock-";
