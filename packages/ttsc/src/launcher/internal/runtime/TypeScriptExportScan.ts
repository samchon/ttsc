import fs from "node:fs";

import { HostInputMetadataSignatures } from "../../../plugin/internal/load/HostInputMetadataSignatures";
import { parseCommonJsExports } from "../parseCommonJsExports";

/**
 * Keep TypeScript export names for later CommonJS scans and at most one
 * small project output for the module load that follows. A barrel can scan
 * a generated root before the program changes it and loads it (#3499).
 * Check its metadata on both paths. Changes that restore every observed
 * field between checks remain indistinguishable.
 *
 * @evidence contracts/common.md#principled-implementation Only the project reader can offer a loadable output. Isolated lowering supplies names alone.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds both results of the same scan.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The reader still owns project selection, compilation and recovery. Each reuse checks the source identity and stamps.
 * @evidence contracts/common.md#meaningful-documentation The summary distinguishes names from pending output.
 * @evidence contracts/portability.md#os-neutral-implementation Native bigint stats follow the physical source supplied by the loader.
 * @evidence contracts/performance.md#efficient-algorithms Each miss reads through the caller and parses the returned text once.
 * @evidence contracts/performance.md#reuse-equivalent-work Multiple barrels can share a target's metadata.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The map has no file count limit. Only one output of at most 128 Ki code units can accompany it.
 */
export class TypeScriptExportScan<Output extends { source: string }> {
  private readonly names = new Map<
    string,
    { signature: string; names: ReturnType<typeof parseCommonJsExports> }
  >();
  private pending?: { file: string; output: Output };

  /**
   * Read names for a physical target. The callback can offer the original
   * owned output even when the scanner needs a separate CommonJS lowering.
   * An unavailable target or failed scan leaves no answer to replay.
   *
   * @evidence contracts/common.md#principled-implementation The scanner parses the CommonJS text and hands off the distinct owned output.
   * @evidence contracts/common.md#clear-and-simple-design The reader controls whether it can offer an output.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Errors from the reader propagate.
   * @evidence contracts/common.md#meaningful-documentation The caller supplies the physical target and the lowering operation.
   * @evidence contracts/portability.md#os-neutral-implementation A regular file supplies a native metadata signature. Unavailable observations discard an earlier answer.
   * @evidence contracts/performance.md#efficient-algorithms One stat checks a hit. A miss adds the delegated read, one parse and a copy of names and edges.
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
    const current = this.current(file);
    if (current === undefined) return null;
    if (current.names !== undefined) return current.names;
    let offered: Output | undefined;
    const source = read(file, (output) => {
      this.pending = undefined;
      offered =
        output !== null && output.source.length <= 128 * 1024
          ? output
          : undefined;
    });
    if (source === null) return null;
    const names = structuredClone(parseCommonJsExports(source));
    this.names.set(file, { signature: current.signature, names });
    if (offered !== undefined) this.pending = { file, output: offered };
    return names;
  }

  /**
   * Transfer the latest small output once if the target still matches.
   *
   * @evidence contracts/common.md#principled-implementation An unrelated load cannot take the pending output.
   * @evidence contracts/common.md#clear-and-simple-design One slot serves the next matching load.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent output falls through to ordinary ownership selection.
   * @evidence contracts/common.md#meaningful-documentation The summary describes transfer and consumption.
   * @evidence contracts/portability.md#os-neutral-implementation The same native file observation governs both names and output.
   * @evidence contracts/performance.md#efficient-algorithms A matching key costs one metadata check. Unrelated loads need no stat.
   * @evidence contracts/performance.md#reuse-equivalent-work The recipient avoids reading the same owned output again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A matching load clears the slot.
   */
  public take(file: string): Output | undefined {
    if (this.pending?.file !== file) return undefined;
    const { output } = this.pending;
    this.pending = undefined;
    return this.current(file)?.names === undefined ? undefined : output;
  }

  /** A changed or missing target invalidates both products of its scan. */
  private current(file: string) {
    let signature: string | undefined;
    try {
      const stat = fs.statSync(file, { bigint: true });
      if (stat.isFile()) signature = HostInputMetadataSignatures.identity(stat);
    } catch {
      // Leave the load to report the native failure.
    }
    const cached = this.names.get(file);
    if (cached !== undefined) {
      if (cached.signature === signature) return cached;
      this.names.delete(file);
    }
    if (this.pending?.file === file) this.pending = undefined;
    if (signature === undefined) return undefined;
    return { signature, names: undefined };
  }
}
