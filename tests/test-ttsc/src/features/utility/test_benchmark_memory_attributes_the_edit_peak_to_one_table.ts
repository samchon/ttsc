import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";

/**
 * Verifies that the launcher and descendants come from the same peak sample.
 *
 * 1. Start with no reading, then sample the launcher's own maximum.
 * 2. Let two descendants raise the total while the launcher shrinks.
 * 3. Tie the total in a later phase, then start a new measurement.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the peak selector with synthetic process tables.
 * @evidence contracts/testing.md#independent-expectations The largest total is 90 MiB, including 10 MiB from the launcher.
 * @evidence contracts/testing.md#distinguishing-cases Summing independent maxima would give 150 MiB. The last sample ties the peak with a different split.
 * @evidence contracts/testing.md#execution-ownership This synchronous unit reads no actual process or clock.
 */
export function test_benchmark_memory_attributes_the_edit_peak_to_one_table(): void {
  const row = (pid: number, resident: number) => ({
    pid,
    parent: pid === 1 ? 0 : 1,
    started: pid,
    resident,
  });
  const empty = Memory.maximum(undefined, 1, [], "first edit");
  assert.equal(empty, undefined);
  const first = Memory.maximum(empty, 1, [row(1, 70)], "first edit");
  const burst = Memory.maximum(
    first,
    1,
    [row(2, 50), row(1, 10), row(3, 30)],
    "burst",
  );
  assert.deepEqual(burst, {
    phase: "burst",
    total: 90,
    launcher: 10,
    descendants: 80,
  });
  assert.equal(Memory.maximum(burst, 1, [row(2, 90)], "repair"), burst);
  assert.deepEqual(Memory.maximum(undefined, 1, [row(2, 4)], "next"), {
    phase: "next",
    total: 4,
    launcher: 0,
    descendants: 4,
  });
}
