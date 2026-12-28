import fs from "node:fs";

import { privateProjectRecordAvailable } from "../../bridge/privateProjectRecordAvailable";

/**
 * What tells one writing of a project's record from the next, or nothing for a
 * record that is not there.
 *
 * Only a regular file is a record. A module that depends on a directory of that
 * name is never told of a change, so every delivery asks here before it hands a
 * record over. A linked target is followed without changing the lexical
 * spelling, except in managed storage, where a link is refused. Byte
 * readability and generation proof remain with readers.
 *
 * The mark `told` makes a record longer, so a clock too coarse to separate two
 * writes cannot hide it.
 *
 * @param privateStorage Whether the record lies in managed storage, whose
 *   folders and file must qualify first.
 * @evidence contracts/common.md#principled-implementation The kind of the entry decides whether a record is there, and size and time tell its writings apart.
 * @evidence contracts/common.md#clear-and-simple-design A delivery with a generation and one after a rejected compile share this question.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The existence of a name does not stand for a record, and an unreadable entry counts as absent.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a directory would cost, how links count and why a coarse clock is enough.
 * @evidence contracts/portability.md#os-neutral-implementation Native metadata supplies the kind, size and time on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One metadata read, after the qualification that managed storage needs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Another process can write or remove the record at any time, so each question looks anew.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function recordStamp(
  file: string,
  privateStorage: boolean,
): string | undefined {
  if (privateStorage && !privateProjectRecordAvailable(file)) return undefined;
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? `${stat.size}:${stat.mtimeMs}` : undefined;
  } catch {
    return undefined;
  }
}
