import assert from "node:assert/strict";

import { reportGoTests } from "../../internal/reportGoTests";

/**
 * Verifies the report of the Go units prints the output of a failed test, of
 * one that never ended, and each line that is no event.
 *
 * The runner asks Go for events, so plain `go test` prints nothing by itself. A
 * build error or the panic of a dead test would be lost.
 *
 * 1. Report a failed test between a line of the build and two tests without an
 *    end.
 * 2. Compare the whole console, and require no failure of the plan.
 *
 * @evidence contracts/testing.md#behavioral-verification The report that `config/test-go.mjs` prints reads event lines in the form of `go test -json`.
 * @evidence contracts/testing.md#independent-expectations The events and the whole console text are literals.
 * @evidence contracts/testing.md#distinguishing-cases A failed test, one that died, one that was cut, the line of a package and a line that is no event differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored lines; no Go command runs.
 */
export async function test_go_report_prints_what_an_unfinished_test_said(): Promise<void> {
  const { failures, printed } = await reportGoTests("linux", [
    [
      "# one",
      ...reportGoTests.ended("TestBroken", "fail", [
        "    d_test.go:3: wrong\n",
      ]),
      { Action: "output", Output: "panic\n", Package: "one", Test: "TestDied" },
      { Action: "output", Output: "FAIL\tone\n", Package: "one" },
      { Action: "output", Output: "cut\n", Package: "one", Test: "TestCut" },
    ],
  ]);
  assert.deepEqual(failures, []);
  assert.equal(
    printed,
    [
      "# one",
      "=== RUN   TestBroken",
      "    d_test.go:3: wrong",
      "--- FAIL: TestBroken",
      "panic",
      "FAIL\tone",
      "cut",
      "Slowest Go tests",
      "  0.50s one TestBroken",
      "",
    ].join("\n"),
  );
}
