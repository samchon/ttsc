import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../internal/pathIdentity/createFilesystemPathIdentityContext";
import type { ITtscCompilerDiagnostic } from "../../../structures/ITtscCompilerDiagnostic";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import { CompilerDiagnostics } from "./CompilerDiagnostics";

/**
 * Suppress complete TypeScript reports repeated by a later project or phase.
 * The caller supplies each original result with its own diagnostic directory.
 * Earlier reports retain their output and each project retains its exit
 * status.
 *
 * @evidence contracts/common.md#principled-implementation A report must match one structured diagnostic and one rendered block. The comparison includes source identity, point, category, code, message chain, rendered excerpt and related locations, and any structured span. Ambiguous or unrecognized output is retained.
 * @evidence contracts/common.md#clear-and-simple-design One collector pairs structured and rendered diagnostics while each producer still owns its relative paths. Workspace checks use it before adding project headers and phase merging uses it before concatenating streams.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts It leaves config and global errors, lint rule reports, incompatible spans and project exit status intact. A matching headline alone cannot suppress a report.
 * @evidence contracts/common.md#meaningful-documentation The description identifies the lifecycle, report order and required path anchor. The filter describes how it handles compiler summaries.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths resolve against the producer's directory and use the shared filesystem identity resolver with best-effort unavailable handling. Reported coordinates and surviving text keep their producer's spelling.
 * @evidence contracts/performance.md#efficient-algorithms A project with candidates indexes its structured headers and scans its two streams, plus one reconstruction of a changed stream. Maps and sets avoid cross-project pairwise report comparisons. Cost includes output and diagnostic text, key hashing and filesystem identity lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work A cycle shares path observations and the identities of reports it has already seen. A new cycle builds fresh state without storing filtered results in a resident project cache.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The collector retains its identity keys and path observations for a workspace cycle or pair of phases. Arrays and indexes are temporary and grow with each report, without a fixed byte ceiling.
 */
export class CompilerDiagnosticReports {
  private readonly files = createFilesystemPathIdentityContext({
    throwOnRealpathError: false,
  });
  private readonly seen = new Set<string>();

  /**
   * Keep the first copy of each comparable report. Rewrite an affected compiler
   * summary when its count agrees with the stream's error reports.
   *
   * @evidence contracts/common.md#principled-implementation A unique structured and rendered pair must agree on their header. Suppression requires an earlier pair with the same complete observable details. A summary changes only when its original total matches the observed stream.
   * @evidence contracts/common.md#clear-and-simple-design The comparison shares one key builder for typed and rendered headers. Stream reconstruction uses the same suppression decision as structured filtering.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only eligible TypeScript source diagnostics enter the index. Missing or ambiguous pairs, incomplete related reports and indented compact output are preserved, and status passes through.
   * @evidence contracts/common.md#meaningful-documentation The method states which copy is retained and when a summary is rewritten. The enclosing class specifies the producer directory argument and cycle lifetime.
   * @evidence contracts/portability.md#os-neutral-implementation Native path resolution interprets project-relative names before the shared identity lookup. Rendered lines keep their original separators, and a rewritten summary uses its own line ending.
   * @evidence contracts/performance.md#efficient-algorithms A per-project header map and cycle set avoid pairwise checks. Candidate projects scan both streams and reconstruct only changed streams. Work includes path observations, parsing, text and key bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work Prior reports and their cached path identities are reused for comparisons for this check cycle. An unchanged result is returned without reconstructing its streams or diagnostics.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The report index and stream arrays are local to the result. Cycle-wide keys and path observations remain reachable from their collector until the workspace checks complete.
   */
  public keepNew(result: TtscBuildResult, cwd: string): TtscBuildResult {
    const key = (diagnostic: ITtscCompilerDiagnostic): string | undefined => {
      const { file, line, character, code, category, messageText } = diagnostic;
      if (
        file === null ||
        !/\.[cm]?[jt]sx?$/i.test(file) ||
        line === undefined ||
        character === undefined ||
        typeof code !== "number" ||
        /^\[[^\]]+\] /.test(messageText)
      )
        return undefined;
      return JSON.stringify([
        this.files.resolve(path.resolve(cwd, file)).key,
        line,
        character,
        code,
        category,
        messageText.split(/\r?\n/, 1)[0],
      ]);
    };

    const diagnostics = new Map<string, number>();
    for (const [index, diagnostic] of result.diagnostics.entries()) {
      const identity = key(diagnostic);
      if (identity !== undefined)
        diagnostics.set(identity, diagnostics.has(identity) ? -1 : index);
    }
    if (diagnostics.size === 0) return result;

    const identifyFile = (file: string): string =>
      this.files.resolve(path.resolve(cwd, file)).key;
    const stderr = scanStream(result.stderr, cwd, key, identifyFile);
    const stdout = scanStream(result.stdout, cwd, key, identifyFile);
    const rendered = new Map<string, Report | null>();
    for (const report of [...stderr.reports, ...stdout.reports])
      rendered.set(report.key, rendered.has(report.key) ? null : report);

    const hidden = new Set<number>();
    for (const [identity, index] of diagnostics) {
      const report = rendered.get(identity);
      if (index === -1 || report == null) continue;
      const diagnostic = result.diagnostics[index]!;
      const comparable = JSON.stringify([
        identity,
        report.details,
        diagnostic.start,
        diagnostic.length,
      ]);
      if (this.seen.has(comparable)) {
        hidden.add(index);
        report.hidden = true;
      } else this.seen.add(comparable);
    }
    if (hidden.size === 0) return result;
    return {
      ...result,
      diagnostics: result.diagnostics.filter((_, index) => !hidden.has(index)),
      stderr: renderStream(result.stderr, stderr),
      stdout: renderStream(result.stdout, stdout),
    };
  }
}

type Report = {
  key: string;
  first: number;
  after: number;
  details: readonly string[];
  error: boolean;
  hidden: boolean;
};

type Stream = {
  lines: readonly string[];
  plain: readonly string[];
  reports: readonly Report[];
};

// TypeScript-Go writes a blank line before the first source gutter. A related
// location has two spaces of indent and uses the same location grammar as the
// primary report. Keep its path in the same coordinate space before comparing.
const RELATED_LOCATION = /^  (\S.*):(\d+):(\d+) - (.*)$/;
const ERROR_SUMMARY =
  /^Found (\d+) errors?(?:\.| in (?:\d+ files\.|the same file, starting at: .+:\d+|.+:\d+))$/;

function scanStream(
  text: string,
  cwd: string,
  key: (diagnostic: ITtscCompilerDiagnostic) => string | undefined,
  identifyFile: (file: string) => string,
): Stream {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const plain = lines.map((line) =>
    CompilerDiagnostics.stripAnsi(line).replace(/\r?\n$/, ""),
  );
  const reports: Report[] = [];
  for (let i = 0; i < plain.length; ++i) {
    const line = plain[i]!;
    const diagnostic = CompilerDiagnostics.parseDiagnosticLine(line, cwd);
    if (diagnostic === null) continue;
    const header = line.slice(0, -diagnostic.messageText.length);
    const format = /(\s+-\s+)?\w+\s+TS\d+:\s*$/.exec(header);
    if (format === null) continue;
    const identity = key(diagnostic);
    if (identity === undefined) continue;

    const first = i;
    const details: string[] = [];
    const messageEnd = readMessageChain(plain, first, details);
    i =
      format[1] === undefined
        ? messageEnd
        : readExcerpt(plain, messageEnd, details);
    const hasExcerpt = i !== messageEnd;
    // Compact output has no source gutter to bound an indented continuation.
    // It could be a message chain or adjacent output from a different writer.
    if (!hasExcerpt && messageEnd !== first) continue;

    let complete = true;
    while (hasExcerpt) {
      let related = i + 1;
      while (plain[related] === "") ++related;
      const match = RELATED_LOCATION.exec(plain[related] ?? "");
      if (
        match === null ||
        CompilerDiagnostics.parseDiagnosticLine(plain[related]!, cwd) !== null
      )
        break;
      details.push(
        JSON.stringify([identifyFile(match[1]!), ...match.slice(2)]),
      );
      const relatedEnd = readMessageChain(plain, related, details);
      i = readExcerpt(plain, relatedEnd, details);
      if (i === relatedEnd) {
        complete = false;
        break;
      }
    }
    if (!complete) continue;
    while (plain[i + 1] === "") ++i;
    const next = plain[i + 1];
    if (
      next !== undefined &&
      (!hasExcerpt || /^\s/.test(next)) &&
      !ERROR_SUMMARY.test(next) &&
      CompilerDiagnostics.parseDiagnosticLine(next, undefined) === null
    )
      continue;
    reports.push({
      key: identity,
      first,
      after: i + 1,
      details,
      error: diagnostic.category === "error",
      hidden: false,
    });
  }
  return { lines, plain, reports };
}

function readMessageChain(
  plain: readonly string[],
  last: number,
  details: string[],
): number {
  for (let next = plain[last + 1]; next !== undefined; next = plain[last + 1]) {
    // Related excerpts start directly after the message chain and their gutter
    // is indented like a continuation. The underline identifies the excerpt.
    if (
      !/^(?: {2})+\S/.test(next) ||
      RELATED_LOCATION.test(next) ||
      CompilerDiagnostics.parseDiagnosticLine(next, undefined) !== null ||
      isExcerptPair(next, plain[last + 2])
    )
      break;
    details.push(next);
    ++last;
  }
  return last;
}

function readExcerpt(
  plain: readonly string[],
  last: number,
  details: string[],
): number {
  let i = last + (plain[last + 1] === "" ? 2 : 1);
  for (;;) {
    const source = plain[i];
    const underline = plain[i + 1];
    if (source === undefined || underline === undefined) break;
    if (last >= i - 1 && /^ *\.\.\. $/.test(source)) {
      details.push(source);
      last = i++;
    } else if (isExcerptPair(source, underline)) {
      details.push(source, underline);
      last = i + 1;
      i += 2;
    } else break;
  }
  return last;
}

function isExcerptPair(source: string, underline: string | undefined): boolean {
  return (
    /^ *\d+ /.test(source) &&
    underline !== undefined &&
    /^ +(?:~+ *)?$/.test(underline)
  );
}

function renderStream(text: string, stream: Stream): string {
  if (!stream.reports.some((report) => report.hidden)) return text;
  const hidden = new Map(
    stream.reports
      .filter((report) => report.hidden)
      .map((report) => [report.first, report]),
  );
  const kept: string[] = [];
  let totalErrors = 0;
  let removedErrors = 0;
  for (let i = 0; i < stream.lines.length; ) {
    const report = hidden.get(i);
    if (report !== undefined) {
      if (report.error) {
        ++totalErrors;
        ++removedErrors;
      }
      i = report.after;
      continue;
    }

    const plain = stream.plain[i]!;
    const summary = ERROR_SUMMARY.exec(plain);
    if (summary === null) {
      if (
        CompilerDiagnostics.parseDiagnosticLine(plain, undefined)?.category ===
        "error"
      )
        ++totalErrors;
      kept.push(stream.lines[i++]!);
      continue;
    }
    const rewrite = removedErrors !== 0 && Number(summary[1]) === totalErrors;
    const remaining = totalErrors - removedErrors;
    totalErrors = 0;
    removedErrors = 0;
    if (!rewrite) {
      kept.push(stream.lines[i++]!);
      continue;
    }
    if (remaining !== 0) {
      const newline = /\r?\n$/.exec(stream.lines[i]!)?.[0] ?? "";
      kept.push(
        `Found ${remaining} ${remaining === 1 ? "error" : "errors"}.${newline}`,
      );
    }
    ++i;
    while (stream.plain[i] === "") ++i;
    if (/^ *Errors +Files *$/.test(stream.plain[i] ?? "")) {
      ++i;
      while (/^ *\d+ {2}.+:\d+$/.test(stream.plain[i] ?? "")) ++i;
      while (stream.plain[i] === "") ++i;
    }
  }
  return kept.join("");
}
