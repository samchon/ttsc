import fs from "node:fs";
import path from "node:path";

import { isOutsideRelativePath } from "../../../compiler/internal/isOutsideRelativePath";
import { isNetworkFolder } from "../../../internal/pathIdentity/keepDrive";
import { LocalEntryTimes } from "./LocalEntryTimes";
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
 * file the Program does not load is one of them, as a JavaScript file whose
 * declarations are missing (samchon/ttsc#2383). The file it ended at is a place
 * too, since nothing else tells when it goes. Behind a link it has two
 * spellings, and both count.
 *
 * The trace leaves one place unnamed: where a package or a module has no
 * directory yet, it names the missing `name.ts` beside it, never `name` itself.
 * That directory is added while it does not exist, or when it came too late for
 * the run. One the import was looked for in stood already, however recently its
 * content changed.
 *
 * Of some packages it names nothing at all: one whose scope or, for an import
 * of a file in it, whose own directory is missing, and any missing one that an
 * ES module imports. The trace says only that every `node_modules` directory
 * above the importer was searched. So the package's directory in each of them,
 * and that of its declarations in `@types`, is added the same way
 * (samchon/ttsc#2906).
 *
 * A path reference, a `files` entry and a project reference are looked up
 * without a trace; the run's own errors name those that were not found
 * (samchon/ttsc#2395).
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
 * @param cwd The directory the run started in, from which its errors name
 *   files.
 * @param times Gives the time of an entry by the clock of this computer. One
 *   made for this call takes an entry of a network drive that changed within a
 *   day for changed since the run began.
 * @evidence contracts/common.md#principled-implementation Every place comes from the compiler's own lookup of an import or a reference it did not find; a manifest changed since the run began is stamped as moved, because the run may have read either state.
 * @evidence contracts/common.md#clear-and-simple-design One pass collects each unresolved import's section and turns its lines into places; running the compiler belongs to the caller.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The one resolution rule applied is where a package's directory lies, and only for a search the trace names; the two error sentences read are pinned against the compiler by a Go unit, as the trace is.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the trace omits and which places above the project are left out and why.
 * @evidence contracts/portability.md#os-neutral-implementation Reported paths become native spellings through path.resolve, and existence is asked of the filesystem.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the lines, one walk above the importer of each unresolved package, and one stat per distinct place or directory of packages that needs one.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each trace is read once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the returned places outlive the call.
 */
export function unresolvedImportPlaces(
  lines: readonly string[],
  root: string,
  since: number,
  files: readonly string[] = [],
  cwd: string = root,
  times: LocalEntryTimes = new LocalEntryTimes(isNetworkFolder),
): UnresolvedImportPlace[] {
  const members = new Set(files);
  const missingFiles = new Set<string>();
  const missingReferences = new Set<string>();
  const missingDirectories = new Set<string>();
  // Directories an import may have passed over without a word.
  const unnamed = new Set<string>();
  const manifests = new Set<string>();
  const foundFiles = new Set<string>();
  // The steps of the import being resolved.
  let section: string[] = [];
  // The import itself and the file, or the package's directory, that has it.
  let specifier = "";
  let importer = "";
  const packagesFor = packageDirectories();
  for (const line of lines) {
    if (/^=+ Resolving (?:module|type reference directive) '/.test(line)) {
      section = [];
      const asked =
        /^=+ Resolving (?:module '(.+)' from|type reference directive '(.+)', containing file) '(.+?)'(?:, root directory '.*')?\. =+$/.exec(
          line,
        );
      specifier = asked?.[1] ?? asked?.[2] ?? "";
      importer = asked === null ? "" : path.resolve(asked[3]!);
      continue;
    }
    const reference =
      /^(?:(.+)\(\d+,\d+\): )?error TS(?:6053: File '(.+)' not found\.|6231: Could not resolve the path '(.+)' with the extensions: (.+)\.)$/.exec(
        line,
      );
    if (reference !== null) {
      const [, from, file, stem, extensions] = reference;
      const target = path.resolve(
        from === undefined ? root : path.dirname(path.resolve(cwd, from)),
        (file ?? stem)!,
      );
      if (extensions !== undefined)
        for (const [, extension] of extensions.matchAll(/'([^']+)'/g))
          missingReferences.add(target + extension);
      else {
        missingReferences.add(target);
        // A project reference may name the directory of its configuration.
        if (!/\.(?:[cm]?[jt]sx?|json)$/i.test(target))
          missingReferences.add(path.join(target, "tsconfig.json"));
      }
      continue;
    }
    const ended =
      /^=+ Module name '.*' was successfully resolved to '(.+?)'(?: with Package ID '.*')?\. =+$/.exec(
        line,
      );
    if (
      ended === null
        ? !/^=+ (?:Module name|Type reference directive) '.*' was not resolved\. =+$/.test(
            line,
          )
        : alwaysLoaded(ended[1]!) || members.has(path.resolve(ended[1]!))
    ) {
      section.push(line);
      continue;
    }
    if (ended !== null) foundFiles.add(path.resolve(ended[1]!));
    const absent: string[] = [];
    const entered = new Set<string>();
    for (const step of section) {
      let match: RegExpExecArray | null;
      if (
        (match =
          /^File '(.+)' does not exist(?: according to earlier cached lookups)?\.$/.exec(
            step,
          ))
      ) {
        const file = path.resolve(match[1]!);
        absent.push(file);
        missingFiles.add(file);
        entered.add(path.dirname(file));
      } else if (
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
      ) {
        const manifest = path.resolve((match[1] ?? match[2])!);
        manifests.add(manifest);
        entered.add(path.dirname(manifest));
      } else if (
        (match =
          /^File '(.+)' exists - use it as a name resolution result\.$/.exec(
            step,
          ))
      )
        foundFiles.add(path.resolve(match[1]!));
    }
    for (const file of absent) {
      const stem = file.replace(/(?:\.d)?\.[cm]?[jt]sx?$/i, "");
      if (stem !== file && !entered.has(stem)) unnamed.add(stem);
    }
    if (
      section.some((step) =>
        step.startsWith("Searching all ancestor node_modules directories for "),
      )
    )
      for (const directory of packagesFor(specifier, importer))
        if (!entered.has(directory)) unnamed.add(directory);
    section = [];
  }
  const readAsItIs = (location: string): boolean =>
    changedBeforeRead(
      times.changedAt(
        location,
        WatchFileSnapshot.changedAt(WatchFileSnapshot.stat(location)),
      ),
      since,
      CLOCK_LAG_MS,
    );
  // One that stood before the run is of no use to it. The directory above tells
  // when it came, since its own time also moves with what it holds.
  for (const directory of unnamed)
    if (
      !WatchPaths.isDirectory(directory) ||
      !readAsItIs(path.dirname(directory))
    )
      missingDirectories.add(directory);
  // A reference names its file outright; no directory can stand for it.
  for (const file of missingReferences) missingFiles.add(file);
  const places: UnresolvedImportPlace[] = [];
  const awaited = awaitsNothingAbove(root);
  for (const directory of missingDirectories)
    if (awaited(directory)) places.push({ kind: "directory", path: directory });
  for (const file of missingFiles)
    if (awaited(file)) places.push({ kind: "file", path: file });
  for (const file of foundFiles)
    if (!members.has(file)) places.push({ kind: "found", path: file });
  for (const manifest of manifests)
    places.push({
      kind: "manifest",
      path: manifest,
      stamp: readAsItIs(manifest)
        ? UnresolvedImportPlace.stamp(manifest)
        : "changed while it was read",
    });
  return places;
}

/**
 * How far the clock of a file time can lag: two ticks of the slowest kernel
 * clock, 15.6 ms on Windows. What started a build changed at least the 60 ms
 * before it that a batch waits (`WatchBatch`). So it never counts as changed
 * during the question that follows the build.
 */
const CLOCK_LAG_MS = 32;

/**
 * Whether the compiler loads a file it resolved an import to whatever the
 * options are. `name.d.css.ts` declares `name.css` and needs an option.
 */
function alwaysLoaded(file: string): boolean {
  return /\.[cm]?ts$/i.test(file) && !/\.d\.[^./\\]+\.ts$/i.test(file);
}

/**
 * Where the compiler looks for an imported package and for its declarations, in
 * each `node_modules` directory that stands at or above the importer. The trace
 * names those that are missing itself.
 */
function packageDirectories(): (
  specifier: string,
  importer: string,
) => string[] {
  const standing = new Map<string, boolean>();
  const stands = (directory: string): boolean => {
    let answer = standing.get(directory);
    if (answer === undefined)
      standing.set(directory, (answer = WatchPaths.isDirectory(directory)));
    return answer;
  };
  return (specifier, importer) => {
    const [first, second] = specifier.split("/");
    if (
      importer === "" ||
      first === undefined ||
      /^(?:$|[.#])/.test(first) ||
      path.isAbsolute(specifier)
    )
      return [];
    const scoped = first.startsWith("@") && second !== undefined;
    const directories: string[] = [];
    for (let directory = importer; ; directory = path.dirname(directory)) {
      const packages = path.join(directory, "node_modules");
      if (path.basename(directory) !== "node_modules" && stands(packages)) {
        directories.push(path.join(packages, first, scoped ? second : ""));
        const declarations = path.join(packages, "@types");
        if (stands(declarations))
          directories.push(
            path.join(
              declarations,
              scoped ? `${first.slice(1)}__${second}` : first,
            ),
          );
      }
      if (path.dirname(directory) === directory) return directories;
    }
  };
}

/**
 * Whether a place can appear without a `package.json` or a `node_modules`
 * directory that does not exist yet above the project.
 */
function awaitsNothingAbove(root: string): (location: string) => boolean {
  const exists = new Map<string, boolean>();
  const above = (directory: string): boolean => {
    const relative = path.relative(directory, root);
    return relative !== "" && !isOutsideRelativePath(relative);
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
