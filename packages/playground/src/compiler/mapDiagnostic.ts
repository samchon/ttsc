import type { ITtscDiagnostic } from "@ttsc/wasm";

import type { ICompilerService } from "../structures/ICompilerService";
import { isLineTerminatorCode } from "./internal/isLineTerminatorCode";
import { isSameVirtualPath } from "./internal/isSameVirtualPath";
import { lineColumnOf } from "./lineColumnOf";

/**
 * Convert a `@ttsc/wasm` diagnostic into the playground's normalized shape.
 *
 * Native positions and spans count UTF-8 bytes; the editor counts UTF-16 units.
 * Source text converts that boundary, including optional coordinates.
 *
 * `file` is the absolute virtual path that holds `source`. A diagnostic of
 * another file has no position in `source`, so it is placed at the start and
 * its message begins with the real location. Without `file`, every diagnostic
 * is taken as one of `source`.
 *
 * @evidence contracts/common.md#principled-implementation Native byte offsets and spans are converted against the same source into UTF-16 editor coordinates; optional line/byte-column metadata supplies the start only when the absolute offset is absent. Coordinates of another file are reported as text because they mean nothing in this source.
 * @evidence contracts/common.md#clear-and-simple-design A single mapping keeps WASM diagnostic fields and UI conventions separate from rendering.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Fallback is based on omitted producer metadata, not special casing a diagnostic code or source fixture.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains producer-to-UI conversion, the foreign-file rule and fallback purpose, following documentation-skill paragraph separation.
 */
export function mapDiagnostic(
  diag: Omit<ITtscDiagnostic, "code"> & { code: number | string },
  source: string,
  file?: string,
): ICompilerService.IDiagnostic {
  const severity = diag.category === "warning" ? "warning" : "error";
  const code =
    typeof diag.code === "number" ? `TS${diag.code}` : String(diag.code);
  if (
    file !== undefined &&
    diag.file &&
    isSameVirtualPath(diag.file, file) === false
  ) {
    const location = [diag.file, diag.line, diag.character]
      .filter((part) => part !== undefined)
      .join(":");
    return {
      line: 1,
      column: 1,
      length: 1,
      severity,
      message: `${location} - ${diag.messageText}`,
      code,
    };
  }
  const start =
    typeof diag.start === "number" &&
    Number.isFinite(diag.start) &&
    diag.start >= 0
      ? utf16OffsetOfBytes(source, diag.start)
      : optionalStart(source, diag.line, diag.character);
  const location = lineColumnOf(source, start);
  const byteLength =
    typeof diag.length === "number" && Number.isFinite(diag.length)
      ? Math.max(0, Math.trunc(diag.length))
      : 0;
  const end = utf16OffsetOfBytes(source, byteLength, start);
  return {
    line: location.line,
    column: location.column,
    length: Math.max(1, end - start),
    severity,
    message: diag.messageText,
    code,
  };
}

/** Convert a UTF-8 byte boundary to its JavaScript string offset. */
function utf16OffsetOfBytes(source: string, bytes: number, start = 0): number {
  let offset = start;
  let consumed = 0;
  while (offset < source.length && consumed < bytes) {
    const code = source.codePointAt(offset)!;
    const width = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (consumed + width > bytes) break;
    consumed += width;
    offset += code > 0xffff ? 2 : 1;
  }
  return offset;
}

/** Optional native line and byte-column metadata uses the same source domain. */
function optionalStart(
  source: string,
  line: number | undefined,
  character: number | undefined,
): number {
  let start = 0;
  const targetLine =
    typeof line === "number" && Number.isFinite(line)
      ? Math.max(1, Math.trunc(line))
      : 1;
  for (
    let current = 1;
    current < targetLine && start < source.length;
    ++current
  ) {
    while (
      start < source.length &&
      !isLineTerminatorCode(source.charCodeAt(start))
    )
      ++start;
    if (start < source.length) {
      const code = source.charCodeAt(start++);
      if (code === 13 && source.charCodeAt(start) === 10) ++start;
    }
  }
  const column =
    typeof character === "number" && Number.isFinite(character)
      ? Math.max(0, Math.trunc(character) - 1)
      : 0;
  // A line past the end leaves `start` behind it, which lineColumnOf clamps.
  return utf16OffsetOfBytes(source, column, start);
}
