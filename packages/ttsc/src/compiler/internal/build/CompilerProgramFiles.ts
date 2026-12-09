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
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure functions of one run's text or report share nothing across runs.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returned arrays and text transfer to the caller; nothing is retained.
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
   * Spell a native host's Program files as the selected compiler lists them.
   *
   * A Go host reads the default libraries from its embedded bundle and names
   * them `bundled:///libs/<name>`, while the installed compiler reads and lists
   * the same files beside its executable. A watch must see one membership
   * whichever of them answered, or it reads the difference as a topology change
   * and tries to watch a name no filesystem holds.
   *
   * @param files The host's Program files: native paths and bundled library
   *   names.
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
   * @evidence contracts/performance.md#efficient-algorithms Linear in the files; only bundled libraries cost an existence check.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure function of its input and the compiler's directory.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Call-local arrays only.
   */
  export function fromHost(
    files: readonly string[],
    compilerBinary: string,
  ): string[] | undefined {
    const libraries = path.dirname(compilerBinary);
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
    return resolved;
  }
}

/** How a Go host names a default library it read from its bundle. */
const BUNDLED_LIBRARY_PREFIX = "bundled:///libs/";
