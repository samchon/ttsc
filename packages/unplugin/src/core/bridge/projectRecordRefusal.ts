import fs from "node:fs";

import { projectSignals } from "./projectSignals";

/**
 * Why a project's record or its signal could not move later, or nothing while
 * both can.
 *
 * The files outlive the process that made them, and the next one may lack the
 * permission to write them: a build as root leaves both to a user who can only
 * read them. An unchanged record is then accepted without a write, and the
 * first edit has nothing to move. A file that is missing refuses nothing here,
 * since whoever creates it learns the same from the creation.
 *
 * @evidence contracts/common.md#principled-implementation The operating system answers for each present file whether this user may write it, which is all that moving it takes.
 * @evidence contracts/common.md#clear-and-simple-design One question over the two files hosts depend on; what a refusal means stays with the caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No probe is written, and the refusal is returned as it was reported.
 * @evidence contracts/common.md#meaningful-documentation The prose states who leaves such files and why an unchanged one hides it.
 * @evidence contracts/portability.md#os-neutral-implementation Native access checks cover POSIX permissions, read-only mounts and the read-only attribute of Windows. A Windows access list is only told by the write itself.
 * @evidence contracts/performance.md#efficient-algorithms Two access checks, whatever the record holds.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Permissions change without a trace, so each writing of a record asks anew.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is opened or retained.
 */
export function projectRecordRefusal(record: string): unknown {
  for (const file of [record, projectSignals.ofProject(record)])
    try {
      fs.accessSync(file, fs.constants.W_OK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return error;
    }
  return undefined;
}
