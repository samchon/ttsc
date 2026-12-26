import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceReleaseMemory } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseMemory.ts";

/**
 * Verifies the benchmark counts the memory of a command and of what it started,
 * and of no process that only names the same identifier.
 *
 * Windows leaves the identifier of an ended parent in its children and gives it
 * to a later process. The benchmark took all those children for the command's
 * own: one `ttsc --noEmit` of 0.41.2 counted 2937 MiB, and equal runs beside it
 * 246 MiB (samchon/ttsc#2910).
 *
 * 1. Observe the command and its descendants in reverse order.
 * 2. Reuse a child's PID outside the tree and then within it.
 * 3. End the command just after it started another child.
 * 4. Reuse the launcher's PID and follow both families past its exit (#3403).
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the function that selects the processes of every reading of the benchmark.
 * @evidence contracts/testing.md#independent-expectations Each authored process is a relative or a stranger by its description, whatever the function answers.
 * @evidence contracts/testing.md#distinguishing-cases A stranger differs from a relative only by its start. An older and a younger one, an identifier that a stranger and one that a relative takes over, and an ended command with and without a successor are separate steps.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored tables; it starts and reads no process.
 */
export function test_benchmark_memory_counts_only_what_a_command_started(): void {
  const members: Map<number, number> = new Map();
  const counted = (...table: Row[]): number[] =>
    TtscBenchmarkPerformanceReleaseMemory.followed(
      COMMAND,
      members,
      table.map(([pid, parent, started]) => ({
        pid,
        parent,
        started,
        resident: 1,
      })),
    )
      .map((entry) => entry.pid)
      .sort((x, y) => x - y);

  const command: Row = [COMMAND, 1, 50];
  const grandchild: Row = [300, 200, 70];
  const later: Row = [500, COMMAND, 100];
  const old: Row = [400, COMMAND, 10];
  const childOfOld: Row = [401, 400, 80];

  assert.deepEqual(counted([0, 0, 0], old, childOfOld), []);

  assert.deepEqual(
    counted(old, childOfOld, grandchild, [200, COMMAND, 60], command),
    [COMMAND, 200, 300],
  );

  assert.deepEqual(
    counted(old, grandchild, [200, 1, 90], [201, 200, 95], command),
    [COMMAND, 300],
  );

  assert.deepEqual(
    counted(old, grandchild, [200, 300, 97], later),
    [200, 300, 500],
  );

  assert.deepEqual(
    counted(old, grandchild, later, [COMMAND, 1, 120], [501, COMMAND, 130]),
    [300, 500],
  );
  assert.deepEqual(
    counted(old, grandchild, later, [501, COMMAND, 130]),
    [300, 500],
    "adopted a child of the replacement launcher",
  );
  assert.deepEqual(
    counted([600, 500, 140], later, [601, COMMAND, 150], [602, 501, 160]),
    [500, 600],
  );
}

/** Identifier of the followed command. */
const COMMAND = 100;

/** A process: its identifier, that of its parent, and its start. */
type Row = [pid: number, parent: number, started: number];
