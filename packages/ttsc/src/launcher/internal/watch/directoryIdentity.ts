import fs from "node:fs";

import { isMissingPathError } from "../../../system/path/isMissingPathError";

/**
 * Tell a directory from another one that takes its path, or undefined where no
 * directory stands.
 *
 * @param unreadable The answer where the system refuses the look, which proves
 *   neither that a directory stands nor that none does. A caller that must not
 *   take a refusal for absence gives the identity it knows.
 * @evidence contracts/common.md#principled-implementation Device, inode and birth time together name one directory; an inode alone can return with its successor. Only an error that names a missing path is taken for absence.
 * @evidence contracts/common.md#clear-and-simple-design One comparable text serves every watch that may be left on a replaced directory.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A path or a modification time never stands for the directory.
 * @evidence contracts/common.md#meaningful-documentation The summary states what is told apart and the undefined case, and the parameter the refused look.
 * @evidence contracts/portability.md#os-neutral-implementation Node's bigint stat keeps file IDs beyond the safe integer range.
 * @evidence contracts/performance.md#efficient-algorithms One stat.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The present state is asked.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
 */
export function directoryIdentity(
  directory: fs.PathLike,
  unreadable?: string,
): string | undefined {
  try {
    const stat = fs.statSync(directory, { bigint: true });
    if (!stat.isDirectory()) return undefined;
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
  } catch (error) {
    return isMissingPathError(error) ? undefined : unreadable;
  }
}
