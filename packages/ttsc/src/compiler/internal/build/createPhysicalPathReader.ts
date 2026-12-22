import fs from "node:fs";
import path from "node:path";

import { realPath } from "../../../launcher/internal/runtime/realPath";

/**
 * Resolve many files to their physical paths with one resolution and one
 * listing per directory, since a resolution per file costs seconds for a large
 * Program on Windows (samchon/ttsc#2470).
 *
 * A file that is no link lies at the physical path of its directory under the
 * name the directory lists. A link, and a name that is listed in another
 * spelling or not at all, is resolved by itself. The answers hold for one use;
 * a later one takes a new reader.
 *
 * @param edges The two requests this reader makes of the file system.
 * @returns A function that answers a missing file with its own spelling, as
 *   `realPath` does.
 * @evidence contracts/common.md#principled-implementation The directory's own listing says which names are links and how each is spelled.
 * @evidence contracts/common.md#clear-and-simple-design One closure over one map serves every file of a Program.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Whatever the listing does not prove is resolved natively.
 * @evidence contracts/common.md#meaningful-documentation The prose states the rule, its exceptions and the lifetime of the answers.
 * @evidence contracts/portability.md#os-neutral-implementation Case, links and short names are decided by the file system, never by the platform's name.
 * @evidence contracts/performance.md#efficient-algorithms The requests grow with the directories and the links, not with the files.
 * @evidence contracts/performance.md#reuse-equivalent-work Files of one directory share its resolution and listing.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The map lives as long as the returned function; no handle stays open.
 */
export function createPhysicalPathReader(
  edges: {
    list: (directory: string) => readonly fs.Dirent[];
    resolve: (target: string) => string;
  } = NATIVE_EDGES,
): (file: string) => string {
  const directories = new Map<
    string,
    { physical: string; plain: ReadonlySet<string> }
  >();
  return (file) => {
    const parent = path.dirname(file);
    let directory = directories.get(parent);
    if (directory === undefined) {
      const plain = new Set<string>();
      try {
        for (const entry of edges.list(parent))
          if (entry.isFile()) plain.add(entry.name);
      } catch {
        // Its files are resolved one by one.
      }
      directory = {
        physical: plain.size === 0 ? parent : edges.resolve(parent),
        plain,
      };
      directories.set(parent, directory);
    }
    const name = path.basename(file);
    return directory.plain.has(name)
      ? path.join(directory.physical, name)
      : edges.resolve(file);
  };
}

const NATIVE_EDGES = {
  list: (directory: string) =>
    fs.readdirSync(directory, { withFileTypes: true }),
  resolve: realPath,
};
