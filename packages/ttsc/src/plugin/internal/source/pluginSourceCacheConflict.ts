import fs from "node:fs";
import path from "node:path";

import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import { pluginSourceCovers } from "./pluginSourceCovers";

/**
 * Return the first cache inside a selected plugin tree by spelling or target.
 * Resolve the existing prefix before appending an uncreated cache suffix. This
 * observes aliases at admission only. It cannot pin later writes.
 *
 * @evidence contracts/common.md#principled-implementation Both names and targets use the source selection rule, including its excluded directories.
 * @evidence contracts/common.md#clear-and-simple-design Store and build admission share one ordered search and preserve the caller's diagnostic paths.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only absent components permit parent fallback. Other failures reach the caller.
 * @evidence contracts/common.md#meaningful-documentation States the missing suffix behavior and the lifetime of the check.
 * @evidence contracts/portability.md#os-neutral-implementation Native Windows paths follow junctions. A one-byte encoding preserves POSIX separators and distinct undecodable targets.
 * @evidence contracts/performance.md#efficient-algorithms Each pair costs two path comparisons at most. Each distinct root needs one realpath plus one per missing component, without listing directories.
 * @evidence contracts/performance.md#reuse-equivalent-work One lookup per resolved spelling serves every pair in this admission. Later calls observe retargeted links.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the current roots and one missing suffix are retained during the search.
 */
export function pluginSourceCacheConflict(
  caches: readonly string[],
  sources: readonly string[],
): { cache: string; source: string } | undefined {
  if (caches.length === 0 || sources.length === 0) return undefined;
  const targets = new Map<string, string>();
  const physical = (directory: string): string => {
    const known = targets.get(directory);
    if (known !== undefined) return known;
    let current = directory;
    const missing: string[] = [];
    for (;;) {
      let base: string;
      try {
        base =
          process.platform === "win32"
            ? fs.realpathSync.native(current)
            : fs.realpathSync
                .native(current, { encoding: "buffer" })
                .toString("latin1");
      } catch (error) {
        const parent = path.dirname(current);
        if (parent === current || !RuntimeFilesystem.isMissingPathError(error))
          throw error;
        missing.push(path.basename(current));
        current = parent;
        continue;
      }
      if (missing.length !== 0) {
        const suffix = missing.reverse().join(path.sep);
        base = path.join(
          base,
          process.platform === "win32"
            ? suffix
            : Buffer.from(suffix).toString("latin1"),
        );
      }
      targets.set(directory, base);
      return base;
    }
  };
  for (const cache of caches) {
    const root = path.resolve(cache);
    for (const source of sources)
      if (
        pluginSourceCovers(source, root, "directory") ||
        pluginSourceCovers(
          physical(path.resolve(source)),
          physical(root),
          "directory",
        )
      )
        return { cache, source };
  }
  return undefined;
}
