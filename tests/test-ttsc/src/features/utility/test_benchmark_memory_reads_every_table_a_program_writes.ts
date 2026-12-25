import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseMemory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";

/**
 * Verifies the benchmark reads each process table that a program writes, with
 * the start of every process, wherever the output is cut.
 *
 * On macOS a table came from `ps`, which counted memory that a process had
 * returned and told no start. Now one program writes the tables of macOS as
 * another does on Windows (samchon/ttsc#2910).
 *
 * 1. Give one table in one piece: it is received with its values in their units.
 * 2. Give two tables, one with the line ends of Windows and a process without a
 *    start, one character at a time: both are received, each at its end.
 * 3. Give two whole tables and the beginning of a third in one piece: the two are
 *    received, and the third only once its end arrives.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the function that reads the output of the programs of macOS and Windows.
 * @evidence contracts/testing.md#independent-expectations Each expected row is written beside the authored text, with memory that is a whole number of MiB.
 * @evidence contracts/testing.md#distinguishing-cases A cut inside a number, a cut at a line end, several tables in one piece, both line ends and a missing start are separate inputs.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored text; it starts and reads no process.
 */
export function test_benchmark_memory_reads_every_table_a_program_writes(): void {
  const received: TtscBenchmarkPerformanceReleaseMemory.IProcess[][] = [];
  const read = TtscBenchmarkPerformanceReleaseMemory.tables((table) =>
    received.push(table),
  );
  const command = {
    pid: 100,
    parent: 1,
    started: 1_766_600_000_123_456,
    resident: 3,
  };
  const child = { ...command, pid: 200, parent: 100, resident: 1 };
  const idle = { pid: 0, parent: 0, started: 0, resident: 0 };

  // 1.
  read("100 1 3145728 1766600000123456\n200 100 1048576 1766600000123456\n.\n");
  assert.deepEqual(received.splice(0), [[command, child]]);

  // 2.
  const first = "0 0 0 \r\n100 1 3145728 1766600000123456\r\n.\r\n";
  for (const character of first) {
    assert.deepEqual(received, []);
    read(character);
  }
  assert.deepEqual(received.splice(0), [[idle, command]]);
  for (const character of "200 100 1048576 1766600000123456\n.\n")
    read(character);
  assert.deepEqual(received.splice(0), [[child]]);

  // 3.
  read("0 0 0 0\n.\n200 100 1048576 1766600000123456\n.\n100 1 31457");
  assert.deepEqual(received.splice(0), [[idle], [child]]);
  read("28 1766600000123456\n");
  assert.deepEqual(received, []);
  read(".\n");
  assert.deepEqual(received, [[command]]);
}
