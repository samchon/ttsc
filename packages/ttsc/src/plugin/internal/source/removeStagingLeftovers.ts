import fs from "node:fs";
import path from "node:path";

import { ProcessIdentity } from "../../../system/process/ProcessIdentity";

/**
 * Remove the `.tmp` files of killed writers directly inside `directory`.
 *
 * Cache files are written under a random `.tmp` name and renamed into place. A
 * process killed in between leaves its file under a name nobody asks for again:
 * a few bytes of metadata, or a whole plugin binary. The rename follows the
 * write at once, so a file nobody wrote for a month
 * (`ProcessIdentity.outlived`) has no writer any more.
 *
 * @param directory A cache directory whose collector sees no single files.
 * @evidence contracts/common.md#principled-implementation Only the staging suffix of this cache's writers and an age no write between its two steps reaches select a file.
 * @evidence contracts/common.md#clear-and-simple-design One listing with one rule serves the binary cache, its entries and the Go object cache.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Published names, directories and links are never touched, and an unreadable age keeps the file.
 * @evidence contracts/common.md#meaningful-documentation The prose states where the files come from, how large they get and why their age is proof.
 * @evidence contracts/portability.md#os-neutral-implementation Node lists, reads the age and removes on every platform; a file another process holds stays for the next pass.
 * @evidence contracts/performance.md#efficient-algorithms One listing, and one stat for each leftover.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Removal is an effect.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Unfinished files end after a month instead of staying as long as their directory.
 */
export function removeStagingLeftovers(directory: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    // Absent or unreadable: nothing this pass can remove.
    return;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".tmp")) continue;
    const file = path.join(directory, entry.name);
    try {
      if (ProcessIdentity.outlived(file)) fs.rmSync(file, { force: true });
    } catch {
      // Left for the next pass.
    }
  }
}
