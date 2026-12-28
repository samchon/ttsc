import crypto from "node:crypto";

/**
 * The digest a store has to keep for a variable: SHA-256 of the quoted value,
 * or of the word null for an unset variable. It is spelled out here, so a unit
 * does not take its expectation from the product. The value may hold no
 * character that JSON escapes.
 */
export function environmentDigest(value: string | null): string {
  return crypto
    .createHash("sha256")
    .update(value === null ? "null" : `"${value}"`)
    .digest("hex");
}
