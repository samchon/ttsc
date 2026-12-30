import crypto from "node:crypto";
import fs from "node:fs";

/**
 * SHA-256 of a file's bytes in hexadecimal, read 64 KiB at a time.
 *
 * A launcher hashes the compiler executable right before it waits for the
 * compiler. A buffer of the whole file, 27 MB for `tsc`, would stay beside the
 * compiler's own memory, because nothing collects garbage in a blocked process
 * (samchon/ttsc#2896).
 *
 * @param file Location to read. A link is followed.
 * @param read Read the next bytes into a buffer, as Node does.
 * @evidence contracts/common.md#principled-implementation Every read appends exactly the bytes it returned until the end of the file, so the digest is the one of the complete content.
 * @evidence contracts/common.md#clear-and-simple-design The function owns the descriptor and the digest; a caller that needs an unchanged file compares its metadata around the call.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The digest covers every byte, and a failed read throws instead of giving a digest of a part.
 * @evidence contracts/common.md#meaningful-documentation The prose names the measured reason to read in parts.
 * @evidence contracts/portability.md#os-neutral-implementation Node opens and reads the native path on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One sequential pass hashes the bytes, with one read for each 64 KiB.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The function keeps no digest; its callers decide from metadata whether an earlier one still holds.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One 64 KiB buffer and one descriptor live for the call, and the descriptor is closed after a failed read too.
 */
export function digestFile(
  file: string,
  read: (
    descriptor: number,
    buffer: Buffer,
    offset: number,
    length: number,
    position: null,
  ) => number = fs.readSync,
): string {
  const hash = crypto.createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const descriptor = fs.openSync(file, "r");
  try {
    for (;;) {
      const count = read(descriptor, buffer, 0, buffer.length, null);
      if (count === 0) return hash.digest("hex");
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    fs.closeSync(descriptor);
  }
}
