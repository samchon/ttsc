import type fs from "node:fs";
import path from "node:path";

import { GoSourceInputs } from "./GoSourceInputs";
import { takesTtscModuleEntry } from "./takesTtscModuleEntry";

/**
 * Walk the entries of a plugin source directory that belong to the plugin.
 *
 * It passes over excluded folders, files with excluded names, and what ttsc's
 * own package root holds beside its Go module. The key of a build, its copy and
 * a watch all walk here, so none of them can take a folder that another leaves
 * out.
 *
 * Each caller reads the folders itself. It decides what a folder that left
 * means, and an error of its reading reaches it unchanged. A folder is reported
 * before the folders below it.
 *
 * @param root The source directory, as the caller names it. The walk judges by
 *   this path and reads nothing.
 * @param reader Paths are native, relative to `root`, and empty for the root.
 * @evidence contracts/common.md#principled-implementation The declared rules for names and for ttsc's own module decide every entry, and a link is never followed. The caller's listing supplies the kind of an entry.
 * @evidence contracts/common.md#clear-and-simple-design One function owns which entries belong to a source. Reading, copying, watching and the answer to a link stay with the callers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No caller repeats a rule or names a folder of its own.
 * @evidence contracts/common.md#meaningful-documentation The prose names the entries passed over, the callers that have to agree and what they own.
 * @evidence contracts/portability.md#os-neutral-implementation Paths use the native separator, and the kinds of a directory entry tell links and junctions from folders on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each taken folder is listed once and each entry judged once. An excluded folder is never listed.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each caller needs the current entries.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The walk retains nothing after it returns.
 */
export function walkPluginSource(root: string, reader: IReader): void {
  visit("");

  function visit(directory: string): void {
    for (const { entry, name } of reader.list(directory)) {
      const relative = path.join(directory, name);
      if (!takesTtscModuleEntry(root, relative)) continue;
      if (entry.isSymbolicLink()) {
        if (
          !GoSourceInputs.shouldPruneDirectory(name) &&
          !GoSourceInputs.shouldOmitSourceFile(name)
        )
          reader.link?.(relative);
      } else if (entry.isDirectory()) {
        if (!GoSourceInputs.shouldPruneDirectory(name)) visit(relative);
      } else if (entry.isFile() && !GoSourceInputs.shouldOmitSourceFile(name))
        reader.file?.(relative);
    }
  }
}

interface IReader {
  /** List a folder of the source. The walk calls it once for each. */
  list(directory: string): Iterable<{
    readonly entry: Pick<
      fs.Dirent,
      "isDirectory" | "isFile" | "isSymbolicLink"
    >;
    readonly name: string;
  }>;

  /** Take a file of the source. */
  file?(relative: string): void;

  /** Answer a link in the place of an entry that would belong to the source. */
  link?(relative: string): void;
}
