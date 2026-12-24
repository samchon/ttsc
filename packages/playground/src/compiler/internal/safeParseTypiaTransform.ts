import type { mapDiagnostic } from "../mapDiagnostic";

/**
 * Typia transform stdout envelope; typescript maps virtual paths to source
 * text.
 *
 * @evidence contracts/common.md#principled-implementation A string-valued source map expresses files the host can write, and the optional findings keep the difference between a source without errors and a source that was not checked.
 * @evidence contracts/common.md#clear-and-simple-design The narrow envelope separates transform payload decoding from compiler result parsing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The map models the registered transform protocol rather than guessed output for a particular source.
 * @evidence contracts/common.md#meaningful-documentation Native prose defines path, text and absence meaning with tag separation under the documentation skill.
 */
export interface ITypiaTransformOutput {
  /**
   * Findings placed on the authored text, from the program that the transform
   * read. Absent when the transform did not check that text; the caller then
   * checks it before the rewritten files replace it.
   */
  diagnostics?: Parameters<typeof mapDiagnostic>[0][];

  /** Rewritten text by absolute or work-directory-relative virtual path. */
  typescript: Record<string, string>;
}

/**
 * Parse the typia transform plugin's stdout into the expected shape. Returns
 * null on any parse / shape mismatch — the caller treats null as "transform
 * produced no usable output".
 *
 * A null `diagnostics`, which a Go plugin writes for an empty list, reads as
 * absent.
 *
 * @evidence contracts/common.md#principled-implementation JSON decoding, a non-array object containing only string source values and a list of messages establish the host-write and reporting preconditions; malformed payloads return null.
 * @evidence contracts/common.md#clear-and-simple-design One decoder validates the envelope before the service mutates MemFS.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejected payloads remain failures instead of coercing unknown values into source text or dropping findings that cannot be read.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains null's failure meaning and decoding boundary, separated from tags under the documentation skill.
 */
export function safeParseTypiaTransform(
  text: string,
): ITypiaTransformOutput | null {
  try {
    const parsed = JSON.parse(text) as
      | (Omit<ITypiaTransformOutput, "diagnostics"> & { diagnostics?: unknown })
      | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !parsed.typescript ||
      typeof parsed.typescript !== "object" ||
      Array.isArray(parsed.typescript) ||
      !Object.values(parsed.typescript).every(
        (value) => typeof value === "string",
      )
    )
      return null;
    const diagnostics = parsed.diagnostics ?? undefined;
    if (diagnostics === undefined) return { typescript: parsed.typescript };
    return isFindingList(diagnostics)
      ? { diagnostics, typescript: parsed.typescript }
      : null;
  } catch {
    return null;
  }
}

/** Whether every entry carries the message that a finding cannot lack. */
function isFindingList(
  value: unknown,
): value is NonNullable<ITypiaTransformOutput["diagnostics"]> {
  return (
    Array.isArray(value) &&
    value.every(
      (entry: { messageText?: unknown } | null) =>
        typeof entry?.messageText === "string",
    )
  );
}
