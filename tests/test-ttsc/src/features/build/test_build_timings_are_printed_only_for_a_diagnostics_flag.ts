import assert from "node:assert/strict";

import { BuildTiming } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildTiming";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies the times of ttsc's own steps follow the output of the compiler.
 *
 * `--diagnostics` asks the compiler for its times. The steps of ttsc belong
 * beside them, on lines of their own, and nowhere without the flag.
 *
 * 1. Record two steps with the flag, and append them to output that ends in a
 *    line, in the middle of one and in nothing.
 * 2. Do the same without the flag, and with the flag turned off.
 *
 * @evidence contracts/testing.md#behavioral-verification The production ledger records steps and renders them into a build result.
 * @evidence contracts/testing.md#independent-expectations The clock's start of the process gives a step of at least the time since then. The text around each number is written out.
 * @evidence contracts/testing.md#distinguishing-cases Output with and without a last line break differ. A flag set to false counts as no flag.
 * @evidence contracts/testing.md#execution-ownership In-process calls that start nothing.
 */
export function test_build_timings_are_printed_only_for_a_diagnostics_flag(): void {
  const result = (stdout: string): TtscBuildResult => ({
    diagnostics: [],
    status: 0,
    stderr: "warned",
    stdout,
  });
  const lines =
    "resolve plugins: \\d+\\.\\d{3}s\n" +
    "native build: \\d+\\.\\d{3}s\n" +
    "ttsc total time: \\d+\\.\\d{3}s\n";
  for (const flag of ["--diagnostics", "--extendedDiagnostics"]) {
    const timing = BuildTiming.createBuildTiming({ passthrough: [flag] });
    const now = process.hrtime.bigint();
    BuildTiming.recordTiming(timing, "resolve plugins", now - 1_500_000_000n);
    assert.match(timing.lines[0]!, /^resolve plugins: [1-9]\d*\.\d{3}s$/);
    BuildTiming.recordTiming(timing, "native build", now);
    for (const [before, kept] of [
      ["", ""],
      ["Files: 1\n", "Files: 1\n"],
      ["Files: 1", "Files: 1\n"],
    ] as const) {
      const appended = BuildTiming.appendTimingOutput(result(before), timing);
      assert.match(appended.stdout, new RegExp(`^${kept}${lines}$`));
      assert.equal(appended.stderr, "warned");
    }
  }

  for (const passthrough of [[], ["--diagnostics", "false"]]) {
    const timing = BuildTiming.createBuildTiming({ passthrough });
    BuildTiming.recordTiming(timing, "resolve plugins", timing.startedAt);
    assert.deepEqual(timing.lines, []);
    const untouched = result("Files: 1");
    assert.equal(BuildTiming.appendTimingOutput(untouched, timing), untouched);
  }
}
