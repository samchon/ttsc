import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseMemory as Memory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";

/**
 * Verifies that the launcher and descendants come from the same peak sample.
 *
 * 1. Start with no reading, then sample the launcher's own maximum.
 * 2. Let two descendants raise the total while the launcher shrinks.
 * 3. Tie the total in a later phase, then start a new measurement.
 * 4. Convert Linux pages to MiB and match surviving processes by start time.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the peak selector with synthetic process tables.
 * @evidence contracts/testing.md#independent-expectations The largest total is 90 MiB, including 10 MiB from the launcher. Linux stat field 24 holds 12,800 pages, or 50 MiB per 4 KiB of page size.
 * @evidence contracts/testing.md#distinguishing-cases Summing independent maxima would give 150 MiB. The last sample ties the peak with a different split. Both word sizes and byte orders carry AT_PAGESZ. Missing or truncated records cannot supply a size.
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

  // Linux stat fields 3 through 24, including a closing parenthesis in comm.
  const stat = "2 (a) b|c) S 1 " + "0 ".repeat(17) + "2 0 12800";
  const child = Memory.linuxRow(2, stat, 4096);
  assert.deepEqual(child, { ...row(2, 50), command: "a) b|c" });
  assert.equal(
    Memory.linuxRow(2, stat, 16384).resident,
    200,
    "ignored the Linux page size",
  );
  assert.equal(Memory.linuxRow(2, stat, 65536).resident, 800);
  // proc_pid_auxv(5) uses native unsigned long pairs. Tag 6 is AT_PAGESZ.
  for (const width of [4, 8] as const)
    for (const order of ["BE", "LE"] as const) {
      const bytes = Buffer.alloc(width * 6 + 1).subarray(1);
      const word = (index: number, value: number) => {
        const offset = index * width + (order === "BE" ? width - 4 : 0);
        if (order === "BE") bytes.writeUInt32BE(value, offset);
        else bytes.writeUInt32LE(value, offset);
      };
      const size = () => Memory.linuxPageSize(bytes, width, order);
      word(0, 3);
      word(1, 6);
      word(2, 6);
      assert.throws(size, /page size/);
      word(3, 16384);
      assert.equal(size(), 16384);
      const truncated = bytes.subarray(0, width * 4 - 1);
      assert.throws(
        () => Memory.linuxPageSize(truncated, width, order),
        /page size/,
      );
      word(0, 0);
      word(1, 0);
      assert.throws(size, /page size/);
    }
  const before = [row(1, 10), row(2, 0), { ...row(3, 40), started: 1 }];
  const peak = [row(1, 10), child, row(3, 20), row(4, 10)];
  assert.deepEqual(Memory.descendants(1, before, peak), [
    { command: "a__b_c", resident: 50, before: 0 },
    { command: "unknown", resident: 20 },
    { command: "unknown", resident: 10 },
  ]);
}
