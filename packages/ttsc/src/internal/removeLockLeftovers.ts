import fs from "node:fs";
import path from "node:path";

import { ProcessIdentity } from "../system/process/ProcessIdentity";

/**
 * Remove what killed processes left half done in a lock's directory, in its
 * history, or in the directory that holds the locks: a generation or an
 * observer record that was never published, a file that asked for the
 * filesystem's clock, an empty directory that tried a rename
 * (`retireLockDirectory`), a holder file whose generation nobody can name any
 * more because its record was lost (`LockRecord`), and a lock of the oldest
 * protocol that was moved aside because its owner had ended
 * (`reclaimPluginBuildLock`).
 *
 * Each has a random name. The unpublished ones live for milliseconds, a holder
 * that works for long renews its file, and nobody looks at a lock moved aside
 * again, so one that is a month old (`ProcessIdentity.outlived`) belongs to
 * nobody. A failure leaves it to a later collection.
 *
 * @param directory A lock's directory, its history or the parent of several.
 * @param kept The name of the holder file of a generation that holds the lock.
 *   A holder that stood still for a month keeps it.
 * @evidence contracts/common.md#principled-implementation Only names the lock protocols give to unpublished or given up work are selected, and only at an age no running acquisition reaches.
 * @evidence contracts/common.md#clear-and-simple-design One pass and one name pattern serve the collectors of every directory lock.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Held generations, tombstones with observers, observers and guards have other names and are never touched here; a holder file removed too early only makes waiters fall back to the record's age.
 * @evidence contracts/common.md#meaningful-documentation The prose names the six kinds and why their age is proof.
 * @evidence contracts/portability.md#os-neutral-implementation Node's removal takes a link as a link, and a refused removal waits for the next pass on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One listing, and one stat for each leftover.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Removal is an effect.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Leftovers of killed processes end after a month instead of accumulating.
 */
export function removeLockLeftovers(directory: string, kept?: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    // Absent or unreadable: nothing this pass can remove.
    return;
  }
  for (const name of names) {
    if (name === kept || !LEFTOVER.test(name)) continue;
    const leftover = path.join(directory, name);
    try {
      if (ProcessIdentity.outlived(leftover))
        fs.rmSync(leftover, { force: true, recursive: true });
    } catch {
      // Left for the next pass.
    }
  }
}

const LEFTOVER =
  /(?:^|\.)(?:(?:observer|legacy)-)?candidate-[0-9a-f-]+$|^(?:clock|holder)-[0-9a-f-]+$|\.probe-[0-9a-f]+$|\.lock\.retired-[0-9a-f]+$/;
