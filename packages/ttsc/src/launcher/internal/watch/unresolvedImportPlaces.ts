import fs from "node:fs";
import path from "node:path";

import { UnresolvedImportPlace } from "./UnresolvedImportPlace";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import { WatchPaths } from "./WatchPaths";
import { changedBeforeRead } from "./planCompilerDirectoryWatchEvent";

/**
 * Read from the compiler's resolution trace where the imports it could not
 * resolve would appear (samchon/ttsc#2231).
 *
 * Only the sections of unresolved imports count, and of those the files and
 * directories found missing and the manifests read. An import that ended at a
 * JavaScript file outside the Program is one of them: its declarations are what
 * is missing (samchon/ttsc#2383).
 *
 * The trace leaves one place unnamed: where a package or a module has no
 * directory yet, it names the missing `name.ts` beside it, never `name` itself.
 * That directory is added while it does not exist.
 *
 * Above the project, every directory up to the root of the disk is asked for a
 * `package.json` and for packages. A manifest or a `node_modules` directory
 * that does not exist there is left out: waiting for it would mean watching the
 * home directory or the disk's root.
 *
 * @param lines The English `--traceResolution` output, trimmed.
 * @param root The project's directory.
 * @param since When the traced run began.
 * @param files The resolved paths of the Program the traced run loaded.
 * @evidence contracts/common.md#principled-implementation Every place comes from the compiler's own resolution of an import it did not resolve; a manifest changed since the run began is stamped as moved, because the run may have read either state.
 * @evidence contracts/common.md#clear-and-simple-design One pass collects each unresolved import's section and turns its lines into places; running the compiler belongs to the caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No resolution rule is reproduced and no diagnostic's text is read.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the trace omits and which places above the project are left out and why.
 * @evidence contracts/portability.md#os-neutral-implementation Reported paths become native spellings through path.resolve, and existence is asked of the filesystem.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the lines and one stat per distinct place that needs one.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each trace is read once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned places outlive the call.
 */
export function unresolvedImportPlaces(
  lines: readonly string[],
  root: string,
  since: number,
  files: readonly string[] = [],
): UnresolvedImportPlace[] {
  const members = new Set(files);
  const missingFiles = new Set<string>();
  const missingDirectories = new Set<string>();
  const manifests = new Set<string>();
  // The steps of the import being resolved.
  let section: string[] = [];
  for (const line of lines) {
    if (/^=+ Resolving (?:module|type reference directive) '/.test(line)) {
      section = [];
      continue;
    }
    const script =
      /^=+ Module name '.*' was successfully resolved to '(.+\.[cm]?jsx?)'(?: with Package ID '.*')?\. =+$/.exec(
        line,
      );
    if (
      script === null
        ? !/^=+ (?:Module name|Type reference directive) '.*' was not resolved\. =+$/.test(
            line,
          )
        : members.has(path.resolve(script[1]!))
    ) {
      section.push(line);
      continue;
    }
    for (const step of section) {
      let match: RegExpExecArray | null;
      if (
        (match =
          /^File '(.+)' does not exist(?: according to earlier cached lookups)?\.$/.exec(
            step,
          ))
      )
        missingFiles.add(path.resolve(match[1]!));
      else if (
        (match =
          /^Directory '(.+)' does not exist, skipping all lookups in it\.$/.exec(
            step,
          ))
      )
        missingDirectories.add(path.resolve(match[1]!));
      else if (
        (match =
          /^(?:Found 'package\.json' at '(.+)'|File '(.+[\\/]package\.json)' exists according to earlier cached lookups)\.$/.exec(
            step,
          ))
      )
        manifests.add(path.resolve((match[1] ?? match[2])!));
    }
    section = [];
  }
  for (const file of missingFiles) {
    const stem = file.replace(/(?:\.d)?\.[cm]?[jt]sx?$/i, "");
    if (stem === file || missingDirectories.has(stem)) continue;
    // One that stood before the run was entered, or is of no use to it.
    if (
      !WatchPaths.isDirectory(stem) ||
      !changedBeforeRead(
        WatchFileSnapshot.changedAt(WatchFileSnapshot.stat(stem)),
        since,
      )
    )
      missingDirectories.add(stem);
  }
  const places: UnresolvedImportPlace[] = [];
  const awaited = awaitsNothingAbove(root);
  for (const directory of missingDirectories)
    if (awaited(directory)) places.push({ kind: "directory", path: directory });
  for (const file of missingFiles)
    if (awaited(file)) places.push({ kind: "file", path: file });
  for (const manifest of manifests)
    places.push({
      kind: "manifest",
      path: manifest,
      stamp: changedBeforeRead(
        WatchFileSnapshot.changedAt(WatchFileSnapshot.stat(manifest)),
        since,
      )
        ? UnresolvedImportPlace.stamp(manifest)
        : "changed while it was read",
    });
  return places;
}

/**
 * Whether a place can appear without a `package.json` or a `node_modules`
 * directory that does not exist yet above the project.
 */
function awaitsNothingAbove(root: string): (location: string) => boolean {
  const exists = new Map<string, boolean>();
  const above = (directory: string): boolean => {
    const relative = path.relative(directory, root);
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  return (location) => {
    let missing = location;
    for (;;) {
      const parent = path.dirname(missing);
      let present = exists.get(parent);
      if (present === undefined)
        exists.set(parent, (present = fs.existsSync(parent)));
      if (present || path.dirname(parent) === parent) break;
      missing = parent;
    }
    const name = path.basename(missing);
    return !(
      (name === "node_modules" || name === "package.json") &&
      above(path.dirname(missing)) &&
      !fs.existsSync(missing)
    );
  };
}
