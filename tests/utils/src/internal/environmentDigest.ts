import crypto from "node:crypto";

/**
 * The digest a store has to keep for a variable: SHA-256 of the quoted value,
 * or of the word null for an unset variable. It is spelled out here, so a unit
 * does not take its expectation from the product. The value may hold no
 * character that JSON escapes.
 *
 * @param value The value of the variable, or null when it is not set.
 * @evidence contracts/common.md#principled-implementation The store keeps SHA-256 of the JSON text of a value, and this states that text without the product's encoder.
 * @evidence contracts/common.md#clear-and-simple-design One hash over one of two texts.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The digest is computed for any value; none is written down for a certain case.
 * @evidence contracts/common.md#meaningful-documentation States both texts, the reason for a second spelling and the characters it does not cover.
 * @evidence contracts/portability.md#os-neutral-implementation Node hashes the UTF-8 bytes of the text on every system.
 * @evidence contracts/performance.md#efficient-algorithms One pass over a short text.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A case asks for each of its few values once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The hash object ends with the call.
 */
export function environmentDigest(value: string | null): string {
  return crypto
    .createHash("sha256")
    .update(value === null ? "null" : `"${value}"`)
    .digest("hex");
}
