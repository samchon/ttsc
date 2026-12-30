import assert from "node:assert/strict";

import createTtscWebsiteBenchmarkHeadlines from "../../../../../website/src/components/benchmark/createTtscWebsiteBenchmarkHeadlines.ts";
import type { ITtscWebsiteBenchmark } from "../../../../../website/src/structures/ITtscWebsiteBenchmark";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the performance summary of the site compares the fastest measured
 * run of each operation, and names no operation that was not measured (#3968).
 *
 * 1. Author the cells of one project, with the fewest milliseconds in the middle
 *    of the threadings, and read the headline of each operation.
 * 2. Take samples and cells away, and read which operations are left.
 *
 * @evidence contracts/testing.md#behavioral-verification The summary draws exactly the headlines that this function returns for its project.
 * @evidence contracts/testing.md#independent-expectations Each expected time is the smallest authored sample, and each factor the quotient of two authored numbers.
 * @evidence contracts/testing.md#distinguishing-cases The fastest run stands neither first nor last. A build has a faster lint pass than a check, and a first ESLint cell has no sample.
 * @evidence contracts/testing.md#execution-ownership The case calls one function with authored cells and renders nothing.
 */
export function test_benchmark_summary_states_only_what_was_measured(): void {
  const failures = new TestFailureLedger();
  const legacy = [
    cell("legacy", "tsc", "build", "multi", [900, 800]),
    cell("legacy", "tsc", "noEmit", "multi", [600]),
    cell("legacy", "eslint", "eslint", "multi", [300]),
    cell("legacy", "prettier", "format", "multi", [400]),
  ];
  const checks = [
    cell("ttsc", "ttsc", "noEmit", "single", [70]),
    cell("ttsc", "ttsc", "noEmit", "checkers2", [90, 30]),
    cell("ttsc", "ttsc", "noEmit", "checkers8", [40]),
  ];
  const rows: [
    name: string,
    cells: ITtscWebsiteBenchmark.Measurement[],
    expected: [op: string, ms: number, factor: number, note: string][],
  ][] = [
    [
      "every operation",
      [
        ...legacy,
        cell("ttsc", "ttsc", "build", "single", [100]),
        ...checks,
        lint("noEmit", "checkers2", [6]),
        lint("noEmit", "checkers4", [3]),
        lint("noEmit", "checkers8", [5]),
        lint("build", "checkers4", [2]),
        cell("ttsc-lint", "ttsc-format", "format", "single", [50]),
        cell("ttsc-lint", "ttsc-format", "format", "multi", [80]),
      ],
      [
        ["Build", 100, 8, "ttsc --singleThreaded vs tsc"],
        ["Type-check", 30, 20, "ttsc --checkers 2 vs tsc"],
        ["Lint", 3, 100, "@ttsc/lint pass vs eslint"],
        ["Format", 50, 8, "ttsc format --singleThreaded vs prettier"],
      ],
    ],
    [
      "an ESLint cell without a sample before one with samples",
      [
        cell("legacy", "eslint", "eslint", "multi", []),
        cell("legacy", "eslint", "noEmit", "multi", [300]),
        lint("noEmit", "multi", [3]),
      ],
      [["Lint", 3, 100, "@ttsc/lint pass vs eslint"]],
    ],
    [
      "a formatter with its default threading",
      [
        ...legacy,
        cell("ttsc-lint", "ttsc-format", "format", "multi", [50]),
        cell("ttsc", "ttsc", "build", "single", []),
      ],
      [["Format", 50, 8, "ttsc format vs prettier"]],
    ],
    ["no legacy toolchain", checks, []],
  ];
  for (const [name, measurements, expected] of rows)
    failures.row(name, () => {
      const headlines = createTtscWebsiteBenchmarkHeadlines({
        name: "project",
        files: 1,
        kind: "app",
        measurements,
      });
      assert.deepEqual(
        headlines.map(({ op, fastMs, factor, note }) => [
          op,
          fastMs,
          factor,
          note,
        ]),
        expected,
      );
    });
  failures.throwIfFailed("the summary states what was not measured");
}

function cell(
  branch: ITtscWebsiteBenchmark.Branch,
  tool: string,
  op: ITtscWebsiteBenchmark.Operation,
  threading: ITtscWebsiteBenchmark.Threading,
  samples: number[],
): ITtscWebsiteBenchmark.Measurement {
  return {
    branch,
    tool: tool as ITtscWebsiteBenchmark.Tool,
    op,
    threading,
    samples,
  };
}

function lint(
  op: ITtscWebsiteBenchmark.Operation,
  threading: ITtscWebsiteBenchmark.Threading,
  lintPluginSamples: number[],
): ITtscWebsiteBenchmark.Measurement {
  return {
    ...cell("ttsc-lint", "ttsc+@ttsc/lint", op, threading, [1_000]),
    lintPluginSamples,
  };
}
