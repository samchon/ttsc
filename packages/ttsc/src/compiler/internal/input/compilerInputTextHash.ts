import { createHash } from "node:crypto";

/**
 * Hash one observed byte buffer under the compiler's BOM decoding rules. UTF-16
 * omits an incomplete trailing unit and big-endian decoding copies its slice
 * before swapping; raw host hashing can still consume the original bytes.
 *
 * @evidence contracts/common.md#principled-implementation Compiler text decoding removes UTF BOMs and preserves the existing incomplete UTF-16 unit rule before hashing.
 * @evidence contracts/common.md#clear-and-simple-design One byte-to-text hash owner lets a current observation share its actual read across compiler and host codecs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The supplied observed bytes determine the hash; no expected digest or stale filesystem reading substitutes for them.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains decoding and the original buffer's continued raw-byte availability.
 * @evidence contracts/portability.md#os-neutral-implementation Encoding comes from observed BOM bytes, independently of platform defaults; big-endian decoding copies before swapping and leaves raw input unchanged.
 * @evidence contracts/performance.md#efficient-algorithms Decoding and hashing scan B bytes; UTF-8 slices share storage, while UTF-16 decoding allocates proportional text and big-endian input requires a copy.
 * @evidence contracts/performance.md#reuse-equivalent-work The caller can derive both codecs from one current read; this pure decoder retains no cross-observation cache.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the digest escapes; temporary decoded text and copied bytes remain call-local.
 */
export function compilerInputTextHash(bytes: Buffer): string {
  return hashText(compilerInputTextBytes(bytes));
}

/**
 * Compute the raw and compiler digests of one observation. An unmarked buffer
 * is already the compiler input, so its digest serves both readers.
 *
 * @param bytes Bytes of the current read, borrowed for this call.
 * @param digest Hash one buffer without modifying it.
 * @evidence contracts/common.md#principled-implementation Both hashes come from one read and the same decoder used by compilerInputTextHash.
 * @evidence contracts/common.md#clear-and-simple-design Buffer identity distinguishes untouched bytes from a slice or conversion.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the decoder can return the original buffer. Neither timestamps nor previous hashes authorize reuse.
 * @evidence contracts/common.md#meaningful-documentation The prose defines both codecs and the lifetime of the input.
 * @evidence contracts/portability.md#os-neutral-implementation Byte order follows the observed mark on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One digest scans unmarked bytes. Marked bytes require one additional digest of the decoded text.
 * @evidence contracts/performance.md#reuse-equivalent-work Only identical inputs within the current call share a digest.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only two strings escape the call.
 */
export function compilerInputHashes(
  bytes: Buffer,
  digest: (value: Buffer) => string = hashText,
): { raw: string; text: string } {
  const text = compilerInputTextBytes(bytes);
  const raw = digest(bytes);
  return { raw, text: text === bytes ? raw : digest(text) };
}

/**
 * Return compiler text bytes without modifying the borrowed input. The result
 * can share its storage. Hashes and import scans use this same view (#3407).
 *
 * @evidence contracts/common.md#principled-implementation The byte order mark selects the compiler's UTF-16 conversion or UTF-8 slice. Incomplete UTF-16 units are ignored.
 * @evidence contracts/common.md#clear-and-simple-design Returning the original buffer for unmarked text lets callers share the raw digest.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the supplied bytes decide the decoding.
 * @evidence contracts/common.md#meaningful-documentation The summary states the ownership of both buffers.
 * @evidence contracts/portability.md#os-neutral-implementation Conversion uses explicit byte order on every host.
 * @evidence contracts/performance.md#efficient-algorithms UTF-8 takes constant work. UTF-16 takes linear work and storage.
 * @evidence contracts/performance.md#reuse-equivalent-work No file is reopened. The caller owns the current observation.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the result escapes.
 */
export function compilerInputTextBytes(bytes: Buffer): Buffer {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const even = bytes.subarray(2, 2 + Math.floor((bytes.length - 2) / 2) * 2);
    return Buffer.from(even.toString("utf16le"), "utf8");
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const even = Buffer.from(
      bytes.subarray(2, 2 + Math.floor((bytes.length - 2) / 2) * 2),
    );
    even.swap16();
    return Buffer.from(even.toString("utf16le"), "utf8");
  }
  return bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
    ? bytes.subarray(3)
    : bytes;
}

function hashText(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
