import fs from "node:fs";
import path from "node:path";

/**
 * The files at any depth of `directory` whose bytes contain `text`.
 *
 * @returns Their sorted paths relative to `directory`.
 * @evidence contracts/common.md#principled-implementation The bytes on the disk decide, so a text is found in a file of any format.
 * @evidence contracts/common.md#clear-and-simple-design One listing, one filter and one order.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An entry that cannot be read fails the case instead of counting as free of the text.
 * @evidence contracts/common.md#meaningful-documentation The prose names the depth and the compared bytes, and the return tag the form of a path.
 * @evidence contracts/portability.md#os-neutral-implementation Node lists and joins native paths; a caller that compares them expects the native separator.
 * @evidence contracts/performance.md#efficient-algorithms Each file of the small fixture folder is read once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A case asks about a folder after the product wrote it, once for each text.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the call.
 */
export function filesHolding(directory: string, text: string): string[] {
  return (fs.readdirSync(directory, { recursive: true }) as string[])
    .filter((name) => {
      const file = path.join(directory, name);
      return fs.statSync(file).isFile() && fs.readFileSync(file).includes(text);
    })
    .sort();
}
