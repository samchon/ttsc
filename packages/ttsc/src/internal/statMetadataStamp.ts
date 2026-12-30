import type fs from "node:fs";

/**
 * Format the native identity, size and both modification/change timestamps of a
 * `BigIntStats` observation as a single colon-delimited stamp string.
 *
 * Callers that validate whether a file changed between observations or across
 * cache records share this single encoding so every metadata stamp includes
 * `dev`, `ino`, `size`, `mtimeNs` and `ctimeNs` in identical order.
 *
 * @param stat BigInt filesystem metadata observation.
 * @evidence contracts/common.md#principled-implementation Encodes device, inode, size, mtimeNs and ctimeNs losslessly from bigint stats.
 * @evidence contracts/common.md#clear-and-simple-design One shared helper replaces repeated metadata-stamp formatting across compiler and runtime cache owners.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure formatting helper with no side effects or heuristics.
 * @evidence contracts/common.md#meaningful-documentation States exact field list and shared encoding role.
 * @evidence contracts/portability.md#os-neutral-implementation Uses Node BigIntStats fields uniformly across platforms so 64-bit Windows file identifiers never lose precision.
 * @evidence contracts/performance.md#efficient-algorithms Direct template interpolation with no intermediate array allocation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Formatting a single stat costs less than memoization.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 */
export function statMetadataStamp(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}
