import fs from "node:fs";

import { parseCommonJsExports } from "../parseCommonJsExports";

/**
 * The CommonJS export names of the JavaScript files that name scans reached,
 * each kept while its file does not change.
 *
 * WARNING (samchon/ttsc#2539): modules that re-export from one package share its
 * files, and each scan used to read and lex all of them again. The metadata is
 * taken before the text, so a file written in between is read once more by the
 * next scan.
 *
 * @evidence contracts/common.md#principled-implementation The file's identity, size and both stamps decide whether kept names still describe it, and they are observed on every question.
 * @evidence contracts/common.md#clear-and-simple-design One question per file; the scan owns the graph and the runtime owns TypeScript targets.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path or package is trusted without its metadata, and an unreadable file keeps nothing.
 * @evidence contracts/common.md#meaningful-documentation The prose states what was repeated, what validates a kept answer and the order of the two observations.
 * @evidence contracts/portability.md#os-neutral-implementation Native bigint metadata identifies the file on every system.
 * @evidence contracts/performance.md#efficient-algorithms An unchanged file costs one stat; a new or changed one adds one read and one lexing.
 * @evidence contracts/performance.md#reuse-equivalent-work Every scan of the process shares the names of an unchanged file.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One list of names per scanned file stays with the instance. The text does not.
 */
export class JavaScriptExportMetadata {
  private readonly files = new Map<
    string,
    { signature: string; metadata: ReturnType<typeof parseCommonJsExports> }
  >();

  /**
   * @param readFile Reads a file's text. A unit case counts these calls.
   * @evidence contracts/common.md#principled-implementation The only edge a caller supplies is the read whose repetition this class prevents.
   * @evidence contracts/common.md#clear-and-simple-design One optional parameter.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The default is the native read.
   * @evidence contracts/common.md#meaningful-documentation The prose says why the read is supplied.
   * @evidence contracts/portability.md#os-neutral-implementation Node reads the native path as given.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Construction runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Construction reuses nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states what it keeps.
   */
  public constructor(
    private readonly readFile: (file: string) => string = (file) =>
      fs.readFileSync(file, "utf8"),
  ) {}

  /**
   * The export names of `file`, or null when it cannot be read.
   *
   * @param file The physical path of a JavaScript file.
   * @evidence contracts/common.md#principled-implementation Kept names are returned only under the metadata they were taken with.
   * @evidence contracts/common.md#clear-and-simple-design One observation, then the kept names or one reading.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure answers null and is asked again next time.
   * @evidence contracts/common.md#meaningful-documentation The null answer is stated.
   * @evidence contracts/portability.md#os-neutral-implementation One native stat of the path as given.
   * @evidence contracts/performance.md#efficient-algorithms One stat, and at most one read and one lexing.
   * @evidence contracts/performance.md#reuse-equivalent-work An unchanged file is not read again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The names are copied, so no part of the text stays referenced.
   */
  public of(file: string): ReturnType<typeof parseCommonJsExports> | null {
    try {
      const stat = fs.statSync(file, { bigint: true });
      const signature = [
        stat.dev,
        stat.ino,
        stat.size,
        stat.mtimeNs,
        stat.ctimeNs,
      ].join(":");
      const kept = this.files.get(file);
      if (kept?.signature === signature) return kept.metadata;
      const metadata = structuredClone(
        parseCommonJsExports(this.readFile(file)),
      );
      this.files.set(file, { signature, metadata });
      return metadata;
    } catch {
      return null;
    }
  }
}
