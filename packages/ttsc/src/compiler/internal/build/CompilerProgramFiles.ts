import fs from "node:fs";
import path from "node:path";

import { RuntimeFilesystem } from "../../../launcher/internal/runtime/RuntimeFilesystem";
import type { RunBuildOptions } from "./RunBuildOptions";

/** The `(line,column): ` that follows a non-pretty diagnostic's file name. */
const DIAGNOSTIC_POSITION = /\(\d+,\d+\): /;

/**
 * Read a Program's files as the upstream compiler lists them: from its
 * `--listFiles` answer within one run's standard output, or from a native
 * host's report, whose bundled default libraries become the compiler's own.
 *
 * The compiler prints each Program file on a line of its own as an absolute
 * path, the same shape `--listFilesOnly` prints and the watch topology already
 * reads. A diagnostic line is no bare path: it carries a position, a category
 * and a code, as `file(1,2): error TS…`, and its continuation lines are
 * indented. A diagnostic of a file on another Windows drive starts with an
 * absolute path, so a line with that position suffix stays output.
 *
 * @evidence contracts/common.md#principled-implementation The compiler's own list is read as printed, with the same absolute-line rule the topology's listing uses, and a host's bundled library is read as the compiler's file beside its executable, so every source agrees on membership.
 * @evidence contracts/common.md#clear-and-simple-design One pure split returns the list and the remaining text, and one translation serves every reader of a host's report; callers decide whether the list stays displayed.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No file is inferred: only lines the compiler printed become members, an empty list is returned as empty for the caller to treat as unavailable, and a bundled library the compiler lacks withdraws a host's report.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the printed shape, why diagnostic lines cannot match it, and why a host names libraries differently.
 * @evidence contracts/portability.md#os-neutral-implementation path.isAbsolute, path.resolve and path.join interpret the compiler's spelling natively, turning forward slashes into the platform separator on Windows.
 * @evidence contracts/performance.md#efficient-algorithms One pass splits output or translates host paths. Library checks can also read the compiler directory.
 * @evidence contracts/performance.md#reuse-equivalent-work A stable host list shares its translation. Each report checks the library names it needs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each live host list retains at most one translation and its library names.
 */
export namespace CompilerProgramFiles {
  /**
   * Split one run's standard output into its listed Program files and the
   * remaining text, line endings of the remaining lines preserved.
   *
   * @param stdout Standard output of a `tsc -p <config> --listFiles` run.
   * @returns The listed files, resolved, and the output without their lines.
   * @evidence contracts/common.md#principled-implementation Only bare absolute-path lines are taken, exactly as listCompilerInputs takes them from `--listFilesOnly`.
   * @evidence contracts/common.md#clear-and-simple-design One loop builds both results.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lines are not filtered by extension or existence; the compiler's answer stands as printed.
   * @evidence contracts/common.md#meaningful-documentation The parameter and result describe the expected run and both outputs.
   * @evidence contracts/portability.md#os-neutral-implementation Native path functions decide absoluteness and spelling.
   * @evidence contracts/performance.md#efficient-algorithms Linear in output lines.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure function of its input.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Call-local arrays only.
   */
  export function split(stdout: string): { files: string[]; rest: string } {
    const files: string[] = [];
    const rest: string[] = [];
    for (const line of stdout.split(/(?<=\n)/)) {
      const trimmed = line.trim();
      if (
        trimmed.length !== 0 &&
        path.isAbsolute(trimmed) &&
        !DIAGNOSTIC_POSITION.test(trimmed)
      )
        files.push(path.resolve(trimmed));
      else rest.push(line);
    }
    return { files, rest: rest.join("") };
  }

  /**
   * What a run adds, after every argument of the user, to answer with nothing
   * but its Program's files and their number.
   *
   * The compiler prints the explanation of `explainFiles` in place of the list,
   * and `--diagnostics` prints the number after the list, which proves that the
   * list is whole ({@link known}). A build is not asked for the number, because
   * the compiler collects its garbage twice to print it.
   */
  export const LISTING_ARGS: readonly string[] = [
    "--listFilesOnly",
    "true",
    "--explainFiles",
    "false",
    "--diagnostics",
    "true",
  ];

  /**
   * Whether a run's list is known to be the whole Program (samchon/ttsc#2461).
   *
   * A compiler that is ended from outside leaves the first part of its list. On
   * Windows it then has an exit status like a run that found errors, so a
   * status other than zero proves nothing. Trust a successful run or the
   * compiler's own count. Without a count the resident watch must match
   * the entire earlier list and rule out additional members (#3532).
   * A single-file watch supplies only the end of its earlier list (#2461).
   *
   * Two lists of which neither is proved say nothing about each other. The
   * compiler writes in blocks, so two ended runs are cut after the same file.
   *
   * @param run The files of one run, its exit status and its standard output.
   * @param last The last whole list for this selection. The watch invalidates
   *   it when it loses track of changes or a host withdraws its report.
   * @returns False when the list may be a part. Its reader lists the project.
   * @evidence contracts/common.md#principled-implementation A count must match when supplied on failure. Without a count a session checks all paths and possible additions. Single-file emit retains its weaker last-path check.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves listings and builds; only a repeated build supplies the memory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unproved list is refused instead of taken for a smaller Program.
   * @evidence contracts/common.md#meaningful-documentation The prose names the outcome that looks alike on Windows and each proof.
   * @evidence contracts/portability.md#os-neutral-implementation The rule never reads the platform, so a cut list is refused alike everywhere.
   * @evidence contracts/performance.md#efficient-algorithms Only failures search stdout for a count. Without one, matching the earlier list costs a pass over its paths before any changed sources need scanning.
   * @evidence contracts/performance.md#reuse-equivalent-work A repeated failure needs no listing while the caller establishes unchanged membership.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller holds one whole list until replacement or invalidation.
   */
  export function known(
    run: { files: readonly string[]; status: number | null; stdout: string },
    last?: RunBuildOptions["lastProgramFile"],
  ): boolean {
    const { files, status } = run;
    if (status === null || files.length === 0) return false;
    if (status !== 0) {
      const count = /^Files:\s+(\d+)\s*$/m.exec(run.stdout);
      if (count !== null) {
        if (Number(count[1]) !== files.length) {
          remember(last, []);
          return false;
        }
      } else if (last !== undefined && "files" in last) {
        const previous = last.files;
        if (
          previous === undefined ||
          previous.length !== files.length ||
          !previous.every((file, index) => file === files[index])
        )
          return false;
        if (last.mayJoin?.(previous)) {
          remember(last, []);
          return false;
        }
      } else if (last?.file !== files.at(-1)) return false;
    }
    remember(last, files);
    return true;
  }

  /**
   * Replace a watch's proof with a current, complete report. An empty list
   * withdraws it. An omitted report leaves it alone.
   *
   * @evidence contracts/common.md#principled-implementation A current report accounts for all preceding edits. Withdrawal clears the proof its owner keeps.
   * @evidence contracts/common.md#clear-and-simple-design Checks, emits and independent listings share this update.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A producer that names no files establishes no positive proof.
   * @evidence contracts/common.md#meaningful-documentation The summary distinguishes empty and absent reports.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths pass through unchanged.
   * @evidence contracts/performance.md#efficient-algorithms One length check and one final element lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The list is borrowed from the producer for comparison after a later failure.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A watch retains one list and releases the previous comparison callback.
   */
  export function remember(
    last: RunBuildOptions["lastProgramFile"],
    files: readonly string[] | undefined,
  ): void {
    if (last === undefined || files === undefined) return;
    if ("files" in last) {
      last.files = files.length === 0 ? undefined : files;
      last.mayJoin = undefined;
    } else last.file = files.at(-1);
  }

  /**
   * Spell a native host's Program files as the selected compiler lists them.
   *
   * A Go host reads the default libraries from its embedded bundle and names
   * them `bundled:///libs/<name>`, while the installed compiler reads and lists
   * the same files beside its executable. A watch must see one membership
   * whichever of them answered, or it reads the difference as a topology change
   * and tries to watch a name no filesystem holds.
   *
   * A resident host keeps its array until membership changes. Reuse its path
   * translation (#2801) but check the libraries on each report. A directory
   * timestamp can repeat and a link can lose its target elsewhere (#3521).
   *
   * @param files Native paths and bundled libraries named by a single path
   *   component. The caller must not change the array afterwards.
   * @param compilerBinary The selected compiler executable, whose directory
   *   holds its default libraries.
   * @returns The frozen translated list, or `undefined` if a library cannot be
   *   confirmed as a regular file. The caller then lists the project itself.
   * @evidence contracts/common.md#principled-implementation A regular directory entry confirms a library beside the executable. Stat follows links and checks names the listing could not confirm.
   * @evidence contracts/common.md#clear-and-simple-design Both resident and one-shot callers use the same translation and file checks.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No earlier observation proves that a library is still present.
   * @evidence contracts/common.md#meaningful-documentation The caller owns the immutable input. The result establishes membership at observation time only.
   * @evidence contracts/portability.md#os-neutral-implementation Native path operations resolve each library name. Stat handles links and different case or normalization without inferring filesystem policy.
   * @evidence contracts/performance.md#efficient-algorithms One pass maps a new list. One library needs one stat. Several share one directory listing and a linear pass over its entries, with a stat per unconfirmed name.
   * @evidence contracts/performance.md#reuse-equivalent-work The same list and compiler directory share the translated array and distinct library paths. Validation never revisits project files.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One weak entry per live list retains its paths and library map. The directory entries and pending names expire on return.
   */
  export function fromHost(
    files: readonly string[],
    compilerBinary: string,
  ): readonly string[] | undefined {
    const directory = path.dirname(compilerBinary);
    let last = translated.get(files);
    if (last?.directory !== directory) {
      const libraries = new Map<string, string>();
      const resolved: string[] = [];
      for (const file of files) {
        if (!file.startsWith(BUNDLED_LIBRARY_PREFIX)) {
          resolved.push(file);
          continue;
        }
        const name = file.slice(BUNDLED_LIBRARY_PREFIX.length);
        if (!name || path.basename(name) !== name) return undefined;
        const library = path.join(directory, name);
        libraries.set(name, library);
        resolved.push(library);
      }
      last = { directory, files: Object.freeze(resolved), libraries };
      translated.set(files, last);
    }
    let pending = last.libraries;
    if (pending.size > 1) {
      const remaining = new Map(pending);
      try {
        const entries = fs.readdirSync(directory, { withFileTypes: true });
        for (const entry of entries) {
          // A lossy decoding of a native name cannot confirm its spelling.
          if (entry.isFile() && !entry.name.includes("\ufffd"))
            remaining.delete(entry.name);
        }
      } catch {
        // A directory can allow lookup of known names but refuse a listing.
      }
      pending = remaining;
    }
    for (const library of pending.values())
      if (!RuntimeFilesystem.isFile(library)) return undefined;
    return last.files;
  }
}

/** The last translation of each list that is still held somewhere. */
const translated = new WeakMap<
  readonly string[],
  {
    directory: string;
    files: readonly string[];
    libraries: ReadonlyMap<string, string>;
  }
>();

/** How a Go host names a default library it read from its bundle. */
const BUNDLED_LIBRARY_PREFIX = "bundled:///libs/";
