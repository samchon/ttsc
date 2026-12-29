import assert from "node:assert/strict";

import { CompilerDiagnosticReports } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerDiagnosticReports";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { withinTimeLimit } from "../../../../utils/src/internal/withinTimeLimit";

/**
 * Verifies the reader of compiler output recognizes the same lines as before,
 * and reads a long run of blanks in one of them once.
 *
 * Two neighboring quantifiers that both accept a blank divide a run of blanks
 * at every place of it before they refuse the line, so the time grew with the
 * square of the run.
 *
 * 1. Suppress a repeated report with each form of underline, and drop each row of
 *    the summary table behind it.
 * 2. Refuse an underline and a row that end otherwise after a million blanks,
 *    within a limit that a repeated reading cannot keep.
 *
 * @evidence contracts/testing.md#behavioral-verification The production collector returns its results for authored text.
 * @evidence contracts/testing.md#independent-expectations The surviving text of each row is written by hand from the layout of TypeScript's pretty output.
 * @evidence contracts/testing.md#distinguishing-cases Underlines with marks, with blanks behind them and with blanks alone contrast with one that ends in a letter; a table row with a position contrasts with one without.
 * @evidence contracts/testing.md#execution-ownership An in-process unit without a compiler; the limit only interrupts a reading that does not end. The source-map comment of an emit belongs to test_a_long_blank_run_behind_a_source_map_comment_is_read_once.
 */
export function test_long_blank_runs_in_compiler_texts_are_read_once(): void {
  const cwd = TestProject.tmpdir("ttsc-blank-runs-");
  const blanks = " ".repeat(1_000_000);

  /** What is left of a report that an earlier project printed as well. */
  const repeated = (underline: string, summary: string): string => {
    const report = `a.ts:1:1 - error TS2322: wrong\n\n1 x\n${underline}\n\n`;
    const result = (stdout: string): TtscBuildResult => ({
      diagnostics: [
        {
          category: "error",
          character: 1,
          code: 2322,
          file: "a.ts",
          line: 1,
          messageText: "wrong",
        },
      ],
      status: 1,
      stderr: "",
      stdout,
    });
    const reports = new CompilerDiagnosticReports();
    reports.keepNew(result(report), cwd);
    return reports.keepNew(result(report + summary), cwd).stdout;
  };

  // 1. The lines of a report and of the table.
  const table = "Found 1 error.\n\nErrors  Files\n";
  const ledger = new TestFailureLedger();
  for (const [underline, row, left] of [
    ["  ~", "", ""],
    [" ~~~  ", "", ""],
    ["   ", "", ""],
    ["  ~", "     1  a.ts:1\n", ""],
    ["  ~", "    12     a b.ts:34\n", ""],
    ["  ~", "     1  a.ts\n", "     1  a.ts\n"],
  ] as const)
    ledger.row(JSON.stringify([underline, row]), () =>
      assert.equal(repeated(underline, row === "" ? "" : table + row), left),
    );
  ledger.row("an underline that ends in a letter", () =>
    assert.match(repeated("  ~x", ""), /^a\.ts:1:1/),
  );
  ledger.throwIfFailed("lines of a repeated report");

  // 2. The same lines with a long run in them.
  assert.ok(
    withinTimeLimit(() => repeated(`${blanks}x`, "")).endsWith("x\n\n"),
  );
  assert.equal(
    withinTimeLimit(() => repeated("  ~", `${table}     1  ${blanks}x\n`)),
    `     1  ${blanks}x\n`,
  );
}
