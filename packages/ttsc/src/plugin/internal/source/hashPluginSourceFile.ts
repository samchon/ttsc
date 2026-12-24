import type crypto from "node:crypto";
import path from "node:path";

/**
 * Add one file to the digest of a plugin source directory.
 *
 * `pluginSourceDigest` hashes a directory this way, and so does the copy a
 * build compiles while it writes it (`SourcePluginWorkspace.materialize`), so a
 * copy proves itself against the key without being read back. Both feed the
 * files in the sorted order of their paths.
 *
 * A JSON header gives the relative path and the exact length of the bytes that
 * follow, so file contents cannot imitate another file's boundary.
 *
 * @param hash The digest of the directory so far.
 * @param relative The file's native path relative to the directory.
 * @param contents The file's bytes.
 * @evidence contracts/common.md#principled-implementation Path, length and bytes frame one file without ambiguity.
 * @evidence contracts/common.md#clear-and-simple-design The framing has one owner for the two readers that must agree on it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The whole contents enter the digest, never metadata in their place.
 * @evidence contracts/common.md#meaningful-documentation The prose names both readers, the order they keep and the purpose of the header.
 * @evidence contracts/portability.md#os-neutral-implementation Separators are normalized for the digest only, so equal trees agree on every platform.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the path and the bytes.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller owns the digest and its reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function hashPluginSourceFile(
  hash: crypto.Hash,
  relative: string,
  contents: Buffer,
): void {
  hash.update(
    JSON.stringify([relative.split(path.sep).join("/"), contents.length]),
  );
  hash.update(contents);
}
