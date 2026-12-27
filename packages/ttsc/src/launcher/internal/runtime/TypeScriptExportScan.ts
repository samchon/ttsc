import { parseCommonJsExports } from "../parseCommonJsExports";

/**
 * Keep TypeScript export names for later CommonJS scans and at most one
 * small project output for the module load that follows.
 *
 * @evidence contracts/common.md#principled-implementation Only the project reader can offer a loadable output. Isolated lowering supplies names alone.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds both results of the same scan.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The reader still owns project selection, compilation and recovery. Path-only reuse can outlive its source (#3499).
 * @evidence contracts/common.md#meaningful-documentation The summary distinguishes names from pending output.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies physical keys.
 * @evidence contracts/performance.md#efficient-algorithms Each miss reads through the caller and parses the returned text once.
 * @evidence contracts/performance.md#reuse-equivalent-work Multiple barrels can share a target's metadata.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The map has no file count limit. Only one output of at most 128 Ki code units can accompany it.
 */
export class TypeScriptExportScan<Output extends { source: string }> {
  private readonly names = new Map<
    string,
    ReturnType<typeof parseCommonJsExports> | null
  >();
  private pending?: { file: string; output: Output };

  /**
   * Read names for a physical target. The callback can offer the original
   * owned output even when the scanner needs a separate CommonJS lowering.
   *
   * @evidence contracts/common.md#principled-implementation The scanner parses the CommonJS text and hands off the distinct owned output.
   * @evidence contracts/common.md#clear-and-simple-design The reader controls whether it can offer an output.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Errors from the reader propagate.
   * @evidence contracts/common.md#meaningful-documentation The caller supplies the physical target and the lowering operation.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The file key is opaque.
   * @evidence contracts/performance.md#efficient-algorithms A miss adds one read, one parse and a copy of names and edges.
   * @evidence contracts/performance.md#reuse-equivalent-work A hit skips the reader and lexer.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Cloning the names releases lexer substrings. A later offer replaces the previous output.
   */
  public read(
    file: string,
    read: (
      file: string,
      offer: (output: Output | null) => void,
    ) => string | null,
  ): ReturnType<typeof parseCommonJsExports> | null {
    const cached = this.names.get(file);
    if (cached !== undefined) return cached;
    const source = read(file, (output) => {
      this.pending =
        output !== null && output.source.length <= 128 * 1024
          ? { file, output }
          : undefined;
    });
    const names =
      source === null ? null : structuredClone(parseCommonJsExports(source));
    this.names.set(file, names);
    return names;
  }

  /**
   * Transfer the latest small output to its load once.
   *
   * @evidence contracts/common.md#principled-implementation An unrelated load cannot take the pending output.
   * @evidence contracts/common.md#clear-and-simple-design One slot serves the next matching load.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent output falls through to ordinary ownership selection.
   * @evidence contracts/common.md#meaningful-documentation The summary describes transfer and consumption.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The file key is opaque.
   * @evidence contracts/performance.md#efficient-algorithms One key comparison decides the transfer.
   * @evidence contracts/performance.md#reuse-equivalent-work The recipient avoids reading the same owned output again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A matching load clears the slot.
   */
  public take(file: string): Output | undefined {
    if (this.pending?.file !== file) return undefined;
    const { output } = this.pending;
    this.pending = undefined;
    return output;
  }
}
