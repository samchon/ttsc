import fs from "node:fs";
import { ProcessIdentity } from "ttsc/internal/process";

/**
 * Whether the process of a `ProcessIdentity.name` is gone, so the partial
 * write, the use marker or the probe directory it left may be removed. A lock
 * names its holder itself (`DirectoryLock` of `ttsc`).
 *
 * Two containers, or Windows and WSL, can share the volume a record lies on,
 * and a process of the other table cannot be asked. It counts as gone once what
 * it left was not written for a day. Work takes seconds, and a process that
 * only idled that long makes a probe or a marker again when it goes on.
 *
 * @param owner The recorded name.
 * @param left What the owner left, whose age decides for another table.
 * @evidence contracts/common.md#principled-implementation `ProcessIdentity.gone` asks where a process can be asked, and a day of silence decides only where it cannot.
 * @evidence contracts/common.md#clear-and-simple-design The rule of one day is all that this function adds to the shared owner of the names.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Age never decides for a process that can be asked, and an unreadable age keeps the owner.
 * @evidence contracts/common.md#meaningful-documentation The prose states who carries such a name, why another table differs and what a wrong answer costs.
 * @evidence contracts/portability.md#os-neutral-implementation The identity's probe and Node's modification time carry the platform differences.
 * @evidence contracts/performance.md#efficient-algorithms One match, then one probe or one stat.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Liveness and age are current observations.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The observation keeps no handle.
 */
export function processIsGone(owner: string, left: string): boolean {
  return ProcessIdentity.gone(owner, () => {
    try {
      return Date.now() - fs.lstatSync(left).mtimeMs > SILENT_AGE_MS;
    } catch {
      return false;
    }
  });
}

/** How long an owner that cannot be asked keeps what it does not write. */
const SILENT_AGE_MS = 24 * 60 * 60 * 1000;
