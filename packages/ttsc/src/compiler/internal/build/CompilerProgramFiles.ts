import fs from "node:fs";
import path from "node:path";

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
 * @evidence contracts/performance.md#efficient-algorithms One pass over the output lines or reported files; storage follows their size.
 * @evidence contracts/performance.md#reuse-equivalent-work A list that a resident host keeps is translated once; the text of one run is read once by its own caller.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the translation of a list is kept, and it leaves with that list.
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
   * status other than zero proves nothing. The list is whole when the run
   * succeeded, when the compiler printed as many `Files:` after it, or when it
   * ends with the same file as an earlier list that was whole: the last file of
   * a Program seldom changes.
   *
   * Two lists of which neither is proved say nothing about each other. The
   * compiler writes in blocks, so two ended runs are cut after the same file.
   *
   * @param run The files of one run, its exit status and its standard output.
   * @param last The end of the last whole list. A list known to be whole
   *   replaces it; a refused one leaves it.
   * @returns False when the list may be a part. Its reader lists the project.
   * @evidence contracts/common.md#principled-implementation Success, the compiler's own count and the end of a list proved before are the only proofs.
   * @evidence contracts/common.md#clear-and-simple-design One predicate serves listings and builds; only a repeated build supplies the memory.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unproved list is refused instead of taken for a smaller Program.
   * @evidence contracts/common.md#meaningful-documentation The prose names the outcome that looks alike on Windows and each proof.
   * @evidence contracts/portability.md#os-neutral-implementation The rule never reads the platform, so a cut list is refused alike everywhere.
   * @evidence contracts/performance.md#efficient-algorithms One search of the text, only for a run that failed.
   * @evidence contracts/performance.md#reuse-equivalent-work A build that keeps failing over one Program needs no listing after its first.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The memory is one path of the caller's.
   */
  export function known(
    run: { files: readonly string[]; status: number | null; stdout: string },
    last?: { file?: string },
  ): boolean {
    const end = run.files.at(-1);
    if (run.status === null || end === undefined) return false;
    const whole =
      run.status === 0 ||
      last?.file === end ||
      Number(/^Files:\s+(\d+)\s*$/m.exec(run.stdout)?.[1]) === run.files.length;
    if (whole && last !== undefined) last.file = end;
    return whole;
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
   * A resident host's transport returns the same array while the Program keeps
   * its files, so the last answer for an array is kept as long as the array is,
   * and stands while the library directory is the same (samchon/ttsc#2801).
   *
   * @param files The host's Program files: native paths and bundled library
   *   names. The caller must not change the array afterwards.
   * @param compilerBinary The selected compiler executable, whose directory
   *   holds its default libraries.
   * @returns The files with every bundled library replaced by the compiler's
   *   own file, or `undefined` when one has no file there: the report then
   *   cannot name the Program, and the caller lists the project itself.
   * @evidence contracts/common.md#principled-implementation The compiler's own library file stands for the bundled one it embeds, so a host report and a compiler listing name one membership.
   * @evidence contracts/common.md#clear-and-simple-design One translation serves every reader of a host's Program files.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A bundled library the compiler lacks withdraws the report instead of passing an unwatchable name on.
   * @evidence contracts/common.md#meaningful-documentation The parameters, both spellings and the withdrawn result are described.
   * @evidence contracts/portability.md#os-neutral-implementation node:path joins the library name under the compiler's native directory.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the files, with an existence check per bundled library; a list translated before costs one directory stat.
   * @evidence contracts/performance.md#reuse-equivalent-work One list is translated once for one state of one compiler directory; another list, a replaced compiler and a withdrawn report are translated again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A weak map holds one answer per list and drops it with the list.
   */
  export function fromHost(
    files: readonly string[],
    compilerBinary: string,
  ): readonly string[] | undefined {
    const libraries = path.dirname(compilerBinary);
    // Adding or removing a library changes its directory.
    const directory = fs.statSync(libraries, {
      bigint: true,
      throwIfNoEntry: false,
    });
    const state = `${libraries}\0${directory?.ino}\0${directory?.mtimeNs}`;
    const last = translated.get(files);
    if (last?.state === state) return last.files;
    const resolved: string[] = [];
    for (const file of files) {
      if (!file.startsWith(BUNDLED_LIBRARY_PREFIX)) {
        resolved.push(file);
        continue;
      }
      const library = path.join(
        libraries,
        file.slice(BUNDLED_LIBRARY_PREFIX.length),
      );
      if (!fs.existsSync(library)) return undefined;
      resolved.push(library);
    }
    translated.set(files, { files: resolved, state });
    return resolved;
  }
}

/** The last translation of each list that is still held somewhere. */
const translated = new WeakMap<
  readonly string[],
  { files: readonly string[]; state: string }
>();

/** How a Go host names a default library it read from its bundle. */
const BUNDLED_LIBRARY_PREFIX = "bundled:///libs/";
