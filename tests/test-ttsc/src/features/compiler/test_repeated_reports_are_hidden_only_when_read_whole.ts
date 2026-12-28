import assert from "node:assert/strict";

import { CompilerDiagnosticReports } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerDiagnosticReports";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a second project hides a report only when it reads all of its text.
 *
 * Two projects that share a file print its reports twice. A report whose end is
 * uncertain has to stay, because the lines left behind would read as a part of
 * the report above them.
 *
 * 1. Print each text for two projects, and keep what the second one shows.
 * 2. Change a single line for the second project, and require its report.
 *
 * @evidence contracts/testing.md#behavioral-verification The production filter reads authored compiler texts of two results.
 * @evidence contracts/testing.md#independent-expectations What is left is a stated part of the authored text, and the kept diagnostics are counted beside it.
 * @evidence contracts/testing.md#distinguishing-cases Each uncertain text stands beside a complete one: a chain without its source, a related place without its source, and a summary that counts others.
 * @evidence contracts/testing.md#execution-ownership In-process calls over an owned temporary folder.
 */
export function test_repeated_reports_are_hidden_only_when_read_whole(): void {
  const cwd = TestProject.tmpdir("ttsc-repeated-reports-");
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
  const pretty = "a.ts:1:1 - error TS2322: wrong\n\n1 x\n  ~\n";
  const compact = "a.ts(1,1): error TS2322: wrong\n";
  const related = `${pretty}\n  b.ts:2:3 - declared here\n`;
  const long = (last: string) => `${pretty}  ... \n9 ${last}\n  ~\n`;
  const foreign = "b.ts:1:1 - error LINT: other\n";
  const ledger = new TestFailureLedger();
  for (const [label, first, second, left] of [
    ["a report with its source", pretty, pretty, ""],
    ["a compact report", compact, compact, ""],
    [
      "a compact report with a chain",
      `${compact}  because\n`,
      `${compact}  because\n`,
      `${compact}  because\n`,
    ],
    ["a related place with its source", related + "2 y\n  ~\n", undefined, ""],
    ["a related place without its source", related, undefined, related],
    ["a report over many lines", long("z"), long("z"), ""],
    ["another last line", long("z"), long("y"), long("y")],
    ["a report of a plugin behind it", pretty, pretty + foreign, foreign],
    [
      "a new report before the summary",
      pretty,
      `${pretty}${foreign}\nFound 2 errors.\n`,
      `${foreign}\nFound 1 error.\n`,
    ],
    [
      "a summary that counts reports of others",
      pretty,
      `${pretty}\nFound 5 errors.\n`,
      "Found 5 errors.\n",
    ],
    ["a summary of nothing else", pretty, `${pretty}\nFound 1 error.\n`, ""],
  ] as const)
    ledger.row(label, () => {
      const reports = new CompilerDiagnosticReports();
      reports.keepNew(result(first), cwd);
      const text = second ?? first;
      const kept = reports.keepNew(result(text), cwd);
      assert.equal(kept.stdout, left);
      assert.equal(kept.diagnostics.length, left === text ? 1 : 0);
    });
  ledger.throwIfFailed("repeated reports");
}
