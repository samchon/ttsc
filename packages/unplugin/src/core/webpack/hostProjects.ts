import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { projectSignals } from "../bridge/projectSignals";

/**
 * Which projects the last build of a webpack or Rspack compiler depended on,
 * kept in one file per compiler beside their records.
 *
 * A build start may compile a project before the host asks its persistent cache
 * about any module (`compileMovedProjects`). The record directory holds the
 * projects of every host of the root, and compiling one that this host does not
 * use would be a whole compile for nothing.
 *
 * Nothing is served on this fact. A project that is missing from the file, or
 * that two compilers of one name write in turn, only runs more modules after a
 * change. `ttsc clean` removes the file with the records.
 *
 * @evidence contracts/common.md#principled-implementation The host's own file dependencies name the projects, restored modules included, so the fact is measured instead of derived from options.
 * @evidence contracts/common.md#clear-and-simple-design One owner writes the names after a build and reads them before the next.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The fact decides only how early a project compiles, and a build start proves every record whatever the file says.
 * @evidence contracts/common.md#meaningful-documentation The prose states who needs the fact, what a wrong one costs and what ends the file.
 * @evidence contracts/portability.md#os-neutral-implementation The file holds base names and its own name is a hexadecimal digest, so no path spelling enters it.
 * @evidence contracts/performance.md#efficient-algorithms One listing and one lookup per project after a build, and one short read before the next.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal names are not written again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One small file per compiler name, mode and output directory remains.
 */
export namespace hostProjects {
  /**
   * Write down the projects a completed build depended on.
   *
   * @param directory The record directory of the host's root.
   * @param host What tells this compiler from others of the root.
   * @param depends Whether the build depended on a file.
   * @evidence contracts/common.md#principled-implementation Every module depends on its project's signal, so the signals among the dependencies name the projects.
   * @evidence contracts/common.md#clear-and-simple-design List the project signals, keep those depended on, write their records' names.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A directory that cannot be read or written leaves the older fact, which costs time and serves nothing stale.
   * @evidence contracts/common.md#meaningful-documentation Parameters and the reason for reading signals are stated.
   * @evidence contracts/portability.md#os-neutral-implementation Signals keep the native spelling their modules registered.
   * @evidence contracts/performance.md#efficient-algorithms One listing, and one lookup for each project signal in it.
   * @evidence contracts/performance.md#reuse-equivalent-work The file is compared first and written only for other names.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The names are local to the call.
   */
  export function note(
    directory: string,
    host: string,
    depends: (file: string) => boolean,
  ): void {
    try {
      const names: string[] = [];
      for (const name of fs.readdirSync(directory)) {
        const signal = path.join(directory, name);
        const record = projectSignals.recordOf(signal);
        if (record !== undefined && depends(signal))
          names.push(path.basename(record));
      }
      const file = fileOf(directory, host);
      const text = JSON.stringify(names.sort());
      if (textOf(file) !== text) fs.writeFileSync(file, text);
    } catch {
      // The next start then tells every module of a moved project.
    }
  }

  /**
   * The records of the projects that {@link note} kept for a compiler.
   *
   * @evidence contracts/common.md#principled-implementation Only base names of records are accepted, so the file cannot lead outside its directory.
   * @evidence contracts/common.md#clear-and-simple-design One read, one decode and one filter.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Torn or foreign content names no project instead of a guessed one.
   * @evidence contracts/common.md#meaningful-documentation The summary names the writer.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths join the directory and the names.
   * @evidence contracts/performance.md#efficient-algorithms One read of a short file.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A session reads it once, at its start.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function read(directory: string, host: string): string[] {
    let names: unknown;
    try {
      names = JSON.parse(textOf(fileOf(directory, host)) ?? "[]");
    } catch {
      return [];
    }
    return (Array.isArray(names) ? names : [])
      .filter(
        (name): name is string =>
          typeof name === "string" &&
          name.endsWith(".json") &&
          path.basename(name) === name,
      )
      .map((name) => path.join(directory, name));
  }
}

function fileOf(directory: string, host: string): string {
  const name = crypto.createHash("sha256").update(host).digest("hex");
  return path.join(directory, `${name.slice(0, 32)}.host`);
}

function textOf(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
