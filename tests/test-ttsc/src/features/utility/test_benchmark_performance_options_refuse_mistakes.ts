import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceOption } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceOption.ts";
import { TtscBenchmarkPerformanceRelease } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceRelease.ts";
import { runBenchmarkCommand } from "../../internal/runBenchmarkCommand";

/**
 * Verifies the performance commands refuse a mistyped option (#3670).
 *
 * 1. Mistype a flag of the sweep, then read a line of valid arguments.
 * 2. Pass the release command one argument too many.
 * 3. Pass the merge command one of its two paths. It ignores further arguments,
 *    which `test_benchmark_carried_cells_lose_to_newer_ones` passes.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the functions that the executables call.
 * @evidence contracts/testing.md#independent-expectations A sweep takes hours and publishes, so a mistyped `--verify-only` must end it at once.
 * @evidence contracts/testing.md#distinguishing-cases The mistyped flag differs in one letter from an accepted one. The separator of pnpm is no option.
 * @evidence contracts/testing.md#execution-ownership The merge command sets the exit code of its process, so it runs in a thread. No command starts a process.
 */
export async function test_benchmark_performance_options_refuse_mistakes(): Promise<void> {
  assert.throws(
    () => TtscBenchmarkPerformanceOption.parse(["--verify-onyl"]),
    /unknown option --verify-onyl; choose /,
    "a mistyped option starts the sweep",
  );
  const parsed = TtscBenchmarkPerformanceOption.parse([
    "--",
    "--verify-only",
    "--project=vue",
    "--cell-filter=^lint",
    "rxjs",
  ]);
  assert.deepEqual([...parsed.flags], ["--verify-only"]);
  assert.deepEqual(parsed.projectArgs, ["vue"]);
  assert.deepEqual(parsed.positional, ["rxjs"]);
  assert.deepEqual(parsed.cellFilters.map(String), ["/^lint/"]);

  for (const argv of [
    ["watch", "candidate", "--fast"],
    ["compare", "--fast"],
  ])
    await assert.rejects(
      TtscBenchmarkPerformanceRelease.main(argv),
      /unexpected argument --fast/,
    );

  const merged = await runBenchmarkCommand(
    new URL(
      "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceWebsiteMerger.ts",
      import.meta.url,
    ),
    "TtscBenchmarkPerformanceWebsiteMerger",
    [],
    [["--", "partials"]],
  );
  assert.deepEqual(merged, { exitCode: 1 });
}
