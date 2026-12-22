import type { ICompilerService } from "../../structures/ICompilerService";

// Match `file:line:col - severity TS<code>: [rule-name] message` lines from
// tsgo's pretty diagnostic renderer. ANSI color escapes are stripped first
// so the matcher works on the exact text rendered in the Lint tab. The file
// begins where a run without spaces and colons does: a rendered source line can
// hold a very long one, which is not read again from each of its characters.
const LINT_LINE_REGEXP =
  /(?:^|[\s:])([^\s:]+):(\d+):(\d+)\s+-\s+(error|warning)\s+TS(\d+):\s+(?:\[([^\]]+)\]\s+)?(.*)$/;
// Strip real ANSI SGR sequences, which always start with ESC (0x1b). The
// leading ESC byte is required — `/\[[0-9;]*m/g` would also chew innocuous
// substrings like "[m" or "[0;1m" inside diagnostic messages, and would
// fail to actually strip the ESC bytes tsgo writes, leaving the
// LINT_LINE_REGEXP unable to anchor on the filename column.
const ANSI_REGEXP = /\x1b\[[0-9;]*m/g;

/**
 * Parse the lint plugin's stderr (tsgo-style pretty diagnostics) into the
 * playground's normalized diagnostic shape.
 *
 * `isSource` tells whether a printed path is the file that holds `source`. A
 * finding of another file has no position in `source`, so it is placed at the
 * start and its message begins with the printed location.
 *
 * @evidence contracts/common.md#principled-implementation The parser recognizes the supported pretty-diagnostic grammar after removing actual ANSI SGR escapes and carries its one-based line and column unchanged into UI records of the same file; another file's coordinates stay in the message.
 * @evidence contracts/common.md#clear-and-simple-design Matching and record construction stay in one pass; the caller owns path resolution and token-span inference remains a local helper rather than a second diagnostic protocol.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown lines are omitted as non-diagnostics; the owning pipeline separately reports plugin failure instead of treating every empty parse as success.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies producer format, the foreign-file rule and normalization responsibility; nearby comments explain ANSI matching reasons under the documentation skill.
 */
export function parseLintDiagnostics(
  stderr: string,
  source: string,
  isSource: (file: string) => boolean,
): ICompilerService.IDiagnostic[] {
  const stripped = stderr.replace(ANSI_REGEXP, "");
  const lines = stripped.split(/\r?\n/);
  const sourceLines = source.split(/\r?\n/);
  const out: ICompilerService.IDiagnostic[] = [];
  for (const line of lines) {
    const m = line.match(LINT_LINE_REGEXP);
    if (!m) continue;
    const [, file, lineStr, colStr, sev, codeStr, rule, message] = m;
    const lineNum = Number(lineStr);
    const colNum = Number(colStr);
    if (!Number.isFinite(lineNum) || !Number.isFinite(colNum)) continue;
    const text = rule ? `[${rule}] ${message ?? ""}` : (message ?? "");
    const severity = sev === "warning" ? "warning" : "error";
    const code = `TS${codeStr ?? ""}`;
    out.push(
      isSource(file!)
        ? {
            line: lineNum,
            column: colNum,
            length: lengthOfTokenAt(sourceLines, lineNum, colNum) ?? 1,
            severity,
            message: text,
            code,
          }
        : {
            line: 1,
            column: 1,
            length: 1,
            severity,
            message: `${file}:${lineStr}:${colStr} - ${text}`,
            code,
          },
    );
  }
  return out;
}

/**
 * Best-effort length of the identifier-like token starting at (`line`,
 * `column`) in `source`. Falls back to 1 when no token is found.
 */
function lengthOfTokenAt(
  lines: readonly string[],
  line: number,
  column: number,
): number | null {
  if (line < 1 || line > lines.length) return null;
  const text = lines[line - 1] ?? "";
  const start = Math.max(0, column - 1);
  const match = text.slice(start).match(/^[\w$]+/);
  if (!match) return null;
  return match[0].length;
}
