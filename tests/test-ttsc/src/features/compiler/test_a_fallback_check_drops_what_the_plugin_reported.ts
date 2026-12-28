import assert from "node:assert/strict";
import path from "node:path";

import { CompilerDiagnostics } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerDiagnostics";
import type { ITtscCompilerDiagnostic } from "../../../../../packages/ttsc/src/structures/ITtscCompilerDiagnostic";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a check that runs behind a failed plugin tells each finding of the
 * plugin once, and loses none that the plugin did not tell.
 *
 * 1. Read one finding from the two line forms of the compiler.
 * 2. Compare one finding of the check with one of the plugin that differs from it
 *    in one part.
 * 3. Filter a check that holds a known and a new finding on both streams.
 * 4. Filter a check without a finding, which failed or passed.
 *
 * @evidence contracts/testing.md#behavioral-verification The production filter returns the result that a build shows, and its entries, both streams and its status are compared.
 * @evidence contracts/testing.md#independent-expectations Entries and remaining texts are literals. Offsets decide only when both reports carry one, and the line and column decide otherwise.
 * @evidence contracts/testing.md#distinguishing-cases Equal, one-sided and unequal offsets, another line, a code as text and another category differ in one part each. A failed check without a finding contrasts with a passed one.
 * @evidence contracts/testing.md#execution-ownership A pure function over literal results; no compiler is started.
 */
export function test_a_fallback_check_drops_what_the_plugin_reported(): void {
  const cwd = path.resolve("diagnostic-policy-root");
  const headline = "Type 'string' is not assignable to type 'number'.";
  const colon = `src/index.ts:5:7 - error TS2322: ${headline}`;
  const paren = `src/index.ts(5,7): error TS2322: ${headline}`;
  const diagnostic: ITtscCompilerDiagnostic = {
    category: "error",
    code: 2322,
    file: path.join(cwd, "src", "index.ts"),
    line: 5,
    character: 7,
    messageText: headline,
  };
  const build = (
    diagnostics: ITtscCompilerDiagnostic[],
    stdout = "",
    stderr = "",
  ): TtscBuildResult => ({ diagnostics, stdout, stderr, status: 1 });
  /** What is left of a check behind a plugin that reported these findings. */
  const left = (
    reported: ITtscCompilerDiagnostic,
    checked: TtscBuildResult,
  ): TtscBuildResult | null =>
    CompilerDiagnostics.filterReportedTypeScriptDiagnostics(
      build([reported]),
      checked,
      cwd,
    );

  // 1. Both forms are one finding.
  const ledger = new TestFailureLedger();
  for (const line of [colon, paren])
    ledger.row(line, () =>
      assert.deepEqual(
        CompilerDiagnostics.parseDiagnosticLine(line, cwd),
        diagnostic,
      ),
    );

  // 2. Which findings are the same.
  for (const [name, reported, checked, known] of [
    ["same rendered position", diagnostic, diagnostic, true],
    ["reported offset only", { ...diagnostic, start: 42 }, diagnostic, true],
    ["checked offset only", diagnostic, { ...diagnostic, start: 42 }, true],
    [
      "equal offsets override the rendered line",
      { ...diagnostic, start: 42 },
      { ...diagnostic, start: 42, line: 6 },
      true,
    ],
    [
      "different offsets",
      { ...diagnostic, start: 42 },
      { ...diagnostic, start: 43 },
      false,
    ],
    ["different line", diagnostic, { ...diagnostic, line: 6 }, false],
    ["code as text", diagnostic, { ...diagnostic, code: "2322" }, false],
    [
      "different category",
      diagnostic,
      { ...diagnostic, category: "warning" },
      false,
    ],
  ] as const)
    ledger.row(name, () => {
      const result = build([checked]);
      assert.equal(left(reported, result), known ? null : result);
    });

  // 3. A known finding goes with its text, and a new one keeps its own.
  ledger.row("a known and a new finding", () => {
    const other: ITtscCompilerDiagnostic = { ...diagnostic, line: 6 };
    const kept = `src/index.ts(6,7): error TS2322: ${headline}`;
    const checked = build(
      [diagnostic, other],
      [
        "before reports",
        paren,
        "  duplicate detail",
        kept,
        "  retained detail",
        "Found 2 errors.",
      ].join("\n"),
      [colon, kept, "Found 2 errors."].join("\n"),
    );
    const partial = left(diagnostic, checked);
    assert.deepEqual(partial, {
      diagnostics: [other],
      status: 1,
      stderr: kept,
      stdout: `before reports\n${kept}\n  retained detail`,
    });
    assert.equal(partial!.diagnostics[0], other);
    assert.deepEqual(checked.diagnostics, [diagnostic, other]);
  });

  // 4. The status speaks when no finding does.
  ledger.row("a failed check without a finding", () => {
    const failed = build([]);
    assert.equal(left(diagnostic, failed), failed);
  });
  ledger.row("a passed check without a finding", () =>
    assert.equal(left(diagnostic, { ...build([]), status: 0 }), null),
  );
  ledger.throwIfFailed("findings of a check behind a failed plugin");
}
