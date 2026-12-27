import type fs from "node:fs";
import path from "node:path";

import type { ITtscCompilerTransformation } from "../../../structures/ITtscCompilerTransformation";
import { nativeCompilerInputFilesystem } from "./nativeCompilerInputFilesystem";

/**
 * Replay the compiler's accessible child-name observation. Regular files and
 * directories are recorded separately; links are classified by their targets.
 * Inaccessible links contribute no entries. A directory read failure returns
 * undefined, which replay treats as the compiler's empty view.
 *
 * Names use UTF-8 byte ordering, matching Go's directory enumeration rather
 * than JavaScript's UTF-16 ordering for supplementary Unicode characters. The
 * supplied filesystem selects the path grammar used for linked children.
 * Pass an empty directoryLinks array to also receive linked directory names
 * in listing order, from the same target classifications (#3551).
 *
 * @evidence contracts/common.md#principled-implementation Native entry kinds and followed link targets produce the compiler's separate directory and regular-file lists, with Go-compatible UTF-8 ordering and failed-read semantics.
 * @evidence contracts/common.md#clear-and-simple-design One observer serves compiler trace capture, runtime replay and bundler watch baselines.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Inaccessible links and unsupported entry kinds remain omitted according to the compiler operation rather than inferred from names or replaced by fabricated membership.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs specify link following, failure semantics, ordering and supplied path grammar, with prose separated from acknowledgment tags as the documentation guidance requires.
 * @evidence contracts/portability.md#os-neutral-implementation Native kinds come from the supplied readdir and following stat operations; the supplied platform chooses win32 or posix child joining without guessing filesystem case policy from the OS.
 * @evidence contracts/performance.md#efficient-algorithms One enumeration examines E entries and follows only links through native child resolution. Sorting files, directories and optionally linked directories costs O(E log E) comparisons. Only lists with surrogates need UTF-8 buffers. No source content is read.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This observes current directory membership once; graph and baseline owners establish whether their captured result can be shared across requests.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Entry lists and sort buffers are observation-local and the synchronous operations retain no descriptor, watcher or task.
 */
export function listCompilerEntries(
  directory: string,
  filesystem: {
    platform?: NodeJS.Platform;
    readdir(file: string): fs.Dirent[];
    stat(file: string): fs.Stats;
  } = nativeCompilerInputFilesystem,
  directoryLinks?: string[],
): ITtscCompilerTransformation.IInputObservation["accessibleEntries"] {
  const directories: string[] = [];
  const files: string[] = [];
  const pathApi =
    (filesystem.platform ?? process.platform) === "win32"
      ? path.win32
      : path.posix;
  let entries: fs.Dirent[];
  try {
    entries = filesystem.readdir(directory);
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      directories.push(entry.name);
      continue;
    }
    if (entry.isFile()) {
      files.push(entry.name);
      continue;
    }
    if (!entry.isSymbolicLink()) continue;
    try {
      const target = filesystem.stat(pathApi.join(directory, entry.name));
      if (target.isDirectory()) {
        directories.push(entry.name);
        directoryLinks?.push(entry.name);
      } else if (target.isFile()) files.push(entry.name);
    } catch {
      // TypeScript-Go omits inaccessible and broken linked entries.
    }
  }
  if (directoryLinks?.length) sortCompilerNames(directoryLinks);
  return {
    directories: sortCompilerNames(directories),
    files: sortCompilerNames(files),
  };
}

/**
 * Sort by the compiler's bytewise lexical ordering. UTF-16 code units order
 * alike unless a name holds a surrogate, so only such names are encoded.
 */
function sortCompilerNames(names: string[]): string[] {
  if (!names.some((name) => /[\ud800-\udfff]/.test(name))) return names.sort();
  const sorted = names
    .map((name) => ({ name, encoded: Buffer.from(name, "utf8") }))
    .sort((left, right) => Buffer.compare(left.encoded, right.encoded));
  for (let i = 0; i < sorted.length; i++) names[i] = sorted[i]!.name;
  return names;
}
