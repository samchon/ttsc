import assert from "node:assert/strict";

import { TypeScriptSyncApi } from "../../../../../packages/ttsc/src/launcher/internal/TypeScriptSyncApi";

/**
 * Verifies synchronous compiler reports keep all diagnostics beyond the
 * JavaScript argument limit and still honor phase boundaries (#3180).
 *
 * 1. Provide a configuration diagnostic and a large group from each phase.
 * 2. Trace every request, including the second global query after checking.
 * 3. Verify every diagnostic and the exact call sequence without emitting.
 *
 * @evidence contracts/testing.md#behavioral-verification The production collector reads a supplied program. Requests and returned diagnostic identities are both observable.
 * @evidence contracts/testing.md#independent-expectations The authored phase order and groups specify the complete report, including configuration and late global diagnostics.
 * @evidence contracts/testing.md#distinguishing-cases Spreading the group as arguments fails before rendering. Omitting either global query or checking after syntax failures changes the trace.
 * @evidence contracts/testing.md#execution-ownership The program consists of local functions returning frozen arrays. No compiler or process starts.
 */
export function test_typescript_sync_api_reports_large_diagnostic_groups(): void {
  const config = Object.freeze([{ code: 1 }]);
  const large = Object.freeze(
    Array.from({ length: 262_144 }, (_, i) => ({ code: i + 2 })),
  );
  const last = Object.freeze([{ code: 999_999 }]);
  for (const [phase, expected] of [
    ["syntax", ["syntax"]],
    ["options", ["syntax", "options", "global"]],
    ["global", ["syntax", "options", "global"]],
    ["semantic", ["syntax", "options", "global", "semantic", "late"]],
    ["late", ["syntax", "options", "global", "semantic", "late"]],
  ] as const) {
    const calls: string[] = [];
    const read = (name: string) => {
      calls.push(name);
      if (name === phase) return large;
      if (phase === "options" && name === "global") return last;
      if (phase === "semantic" && name === "late") return last;
      return [];
    };
    const report = TypeScriptSyncApi.reportedDiagnostics({
      getConfigFileParsingDiagnostics: () => config,
      getSyntacticDiagnostics: () => read("syntax"),
      getProgramDiagnostics: () => read("options"),
      getGlobalDiagnostics: () =>
        read(calls.includes("global") ? "late" : "global"),
      getSemanticDiagnostics: () => read("semantic"),
      emitToString: () => assert.fail("unexpected emit"),
    });
    assert.deepEqual(calls, expected);
    const tail = phase === "options" || phase === "semantic";
    assert.equal(report.length, 1 + large.length + Number(tail));
    assert.equal(report[0], config[0]);
    for (let i = 0; i < large.length; ++i)
      assert.equal(report[i + 1], large[i]);
    if (tail) assert.equal(report.at(-1), last[0]);
  }
}
