import crypto from "node:crypto";
import path from "node:path";

import { collectPluginSourceFiles } from "./collectPluginSourceFiles";
import { hashPluginSourceFile } from "./hashPluginSourceFile";
import { readPluginSourceFile } from "./readPluginSourceFile";

/**
 * Hash selected sources and optionally report the paths the digest reads.
 *
 * @param directory The plugin root.
 * @param observe Receive native file paths during this read.
 * @returns The framed source digest in lowercase hexadecimal.
 * @evidence contracts/common.md#principled-implementation Each selected file contributes its relative name and exact bytes in selection order.
 * @evidence contracts/common.md#clear-and-simple-design The public digest and the watch observation share one reader.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a name nor its metadata stands for content.
 * @evidence contracts/common.md#meaningful-documentation The observer receives file paths from the same selection as the hash.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths reach the filesystem. The existing framing owns relative path serialization.
 * @evidence contracts/performance.md#efficient-algorithms After source selection, each path and byte sequence is processed once.
 * @evidence contracts/performance.md#reuse-equivalent-work The observation needs neither a second walk nor another read.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The selected list and the current file buffer stay local to the digest.
 */
export function readPluginSourceDigest(
  directory: string,
  observe?: (file: string) => void,
): string {
  const hash = crypto.createHash("sha256");
  for (const file of collectPluginSourceFiles(directory)) {
    observe?.(file);
    const current = readPluginSourceFile(file);
    if (current === undefined)
      throw new Error(
        `ttsc: plugin source is no longer a regular file: ${file}`,
      );
    hashPluginSourceFile(hash, path.relative(directory, file), current.bytes);
  }
  return hash.digest("hex");
}
