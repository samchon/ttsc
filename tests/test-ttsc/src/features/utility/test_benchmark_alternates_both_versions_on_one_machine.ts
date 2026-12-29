import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceRelease as Release } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceRelease.ts";
import { TtscBenchmarkPerformanceReleaseReport as Report } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseReport.ts";
import type { ITtscBenchmarkPerformanceRelease as Comparison } from "../../../../../benchmarks/performance/src/structures/ITtscBenchmarkPerformanceRelease.ts";

/**
 * Verifies that the speed of the machine decides no verdict on a version. Two
 * runners once judged one tree in opposite ways (samchon/ttsc#3598).
 *
 * 1. Give both versions equal work on a machine that slows with every command.
 *    Check the order of the turns, the discarded first one and the verdict.
 * 2. Take the same samples version by version: they look like a regression.
 * 3. Give one version 1.8 times or half the work: the verdict says so.
 *
 * @evidence contracts/testing.md#behavioral-verification The production schedule runs an authored task and feeds the production verdict.
 * @evidence contracts/testing.md#independent-expectations The order A B B A and the quartiles of a linear slowdown are worked out by hand.
 * @evidence contracts/testing.md#distinguishing-cases Equal work measured in blocks reads as worse, so the case fails once the turns stop alternating.
 * @evidence contracts/testing.md#execution-ownership The task is a counter. No command, timer or file is used.
 */
export async function test_benchmark_alternates_both_versions_on_one_machine(): Promise<void> {
  const measure = async (factor: number) => {
    const order: string[] = [];
    const lines: string[] = [];
    const time: Comparison.IMeasure = {
      name: "command",
      samples: { candidate: [], release: [] },
      unit: "ms",
    };
    const memory: Comparison.IMeasure = {
      name: "command, peak",
      samples: { candidate: [], release: [] },
      unit: "MiB",
    };
    let commands = 0;
    await Release.alternate({
      log: (line) => lines.push(line),
      memoryTurns: 2,
      report: {
        record: (name, unit, variant, value) => {
          const row = unit === "ms" ? time : memory;
          assert.equal(name, row.name);
          row.samples[variant].push(value);
        },
      },
      task: async (variant, record, observed) => {
        order.push(`${observed ? "memory" : "time"} ${variant}`);
        const slowed = 100 + 10 * commands++;
        record(time.name, "ms", slowed * (variant === "release" ? 1 : factor));
        record(memory.name, "MiB", commands);
      },
      turns: 9,
      variants: ["release", "candidate"],
    });
    return { lines, memory, order, time };
  };

  const equal = await measure(1);
  const [a, b] = ["time release", "time candidate"];
  const [c, d] = ["memory release", "memory candidate"];
  assert.deepEqual(equal.order, [
    ...[b, a],
    ...[a, b, b, a, a, b, b, a, a, b, b, a, a, b, b, a, a, b],
    ...[c, d, d, c],
  ]);
  // The first two commands took 100 and 110 ms and count for neither.
  assert.deepEqual(
    equal.time.samples.release,
    [120, 150, 160, 190, 200, 230, 240, 270, 280],
  );
  assert.deepEqual(
    equal.time.samples.candidate,
    [130, 140, 170, 180, 210, 220, 250, 260, 290],
  );
  assert.deepEqual(equal.memory.samples, {
    candidate: [22, 23],
    release: [21, 24],
  });
  assert.equal(equal.lines[0], "-1 candidate: command 100.0 ms\n");
  assert.equal(equal.lines.at(-1), "1 release: command, peak 24.0 MiB\n");
  assert.equal(Report.verdict(equal.time), "equal");

  const samples = [
    ...equal.time.samples.release,
    ...equal.time.samples.candidate,
  ].sort((x, y) => x - y);
  assert.equal(
    Report.verdict({
      ...equal.time,
      samples: { candidate: samples.slice(9), release: samples.slice(0, 9) },
    }),
    "worse",
  );

  for (const [factor, verdict] of [
    [1.8, "worse"],
    [0.5, "better"],
  ] as const)
    assert.equal(Report.verdict((await measure(factor)).time), verdict);
}
