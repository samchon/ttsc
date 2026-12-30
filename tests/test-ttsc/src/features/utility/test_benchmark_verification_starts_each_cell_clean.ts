import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceVerifier } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceVerifier.ts";
import type { ITtscBenchmarkPerformanceProject } from "../../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceProject.ts";

/**
 * Verifies each verified cell starts and ends with a clean clone (#3700).
 *
 * 1. Verify a fixture whose formatter runs in two cells. The first one fails.
 * 2. Read the order of the checks, restorations and commands.
 * 3. Verify it again with a command that throws.
 *
 * @evidence contracts/testing.md#behavioral-verification `--verify-only` runs its cells with this method.
 * @evidence contracts/testing.md#independent-expectations The measurement checks and restores the clone around each cell, and a verified clone must be ready for it.
 * @evidence contracts/testing.md#distinguishing-cases A command that succeeds, one that fails and one that throws each leave a clean clone.
 * @evidence contracts/testing.md#execution-ownership The case replaces the commands and Git by a list and starts no process.
 */
export function test_benchmark_verification_starts_each_cell_clean(): void {
  const events: string[] = [];
  const outcomes = [false, true];
  const project = {
    name: "vue",
    commands: {
      legacy: {},
      ttsc: {},
      "ttsc-lint": { format: [{ cmd: "ttsc format" }] },
    },
  } as unknown as ITtscBenchmarkPerformanceProject;
  const verifier = new TtscBenchmarkPerformanceVerifier({
    cell: { flags: new Set(), cellFilters: [] },
    process: {
      run: () => {
        events.push("run");
        const ok = outcomes.shift();
        if (ok === undefined) throw new Error("the file helper failed");
        return { ok, status: ok ? 0 : 1, outcome: "exit 1", ms: 1, log: "" };
      },
    },
    worktree: {
      assertClean: () => events.push("check"),
      cleanup: () => events.push("clean"),
      cloneDirectory: () => "clone",
    },
  } as unknown as TtscBenchmarkPerformanceVerifier.IOptions);

  assert.throws(
    () => verifier.projects([project]),
    /vue:ttsc-lint:format:single failed/,
  );
  const cell = ["check", "clean", "run", "clean"];
  assert.deepEqual(
    events.splice(0),
    [...cell, ...cell],
    "a cell sees what the one before it left",
  );
  assert.throws(() => verifier.projects([project]), /the file helper failed/);
  assert.deepEqual(events, cell);
}
