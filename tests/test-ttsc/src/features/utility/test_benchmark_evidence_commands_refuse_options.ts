import assert from "node:assert/strict";

import { EvidenceBenchmarkArgument } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkArgument.ts";

/**
 * Verifies a mistyped option is no path of an Evidence command (#3670).
 *
 * 1. Read run ids, paths and stages, with the separator of pnpm between them.
 * 2. Mistype an option, leave out a run id and pass a path too many.
 *
 * @evidence contracts/testing.md#behavioral-verification The report, chart, coverage, reconcile and audit commands read their arguments with these functions.
 * @evidence contracts/testing.md#independent-expectations A report replaces the files of its directory, so an option must never name one.
 * @evidence contracts/testing.md#distinguishing-cases Each refused list differs from an accepted one in one argument. A log path keeps every later equals sign.
 * @evidence contracts/testing.md#execution-ownership The case passes argument lists and runs no command.
 */
export function test_benchmark_evidence_commands_refuse_options(): void {
  const { paths, selection, stages } = EvidenceBenchmarkArgument;
  assert.deepEqual(
    selection("report", ["--run-id", "a", "--", "out", "--run-id", "b"], 1),
    { runIds: ["a", "b"], paths: ["out"] },
  );
  for (const argv of [["--run-ids", "a"], ["--run-id=a"], ["out", "other"]])
    assert.throws(
      () => selection("report", argv, 1),
      /Unexpected benchmark report argument/,
    );
  for (const argv of [["--run-id"], ["--run-id", "--run-id"]])
    assert.throws(
      () => selection("report", argv, 1),
      /Missing value after --run-id/,
    );

  assert.deepEqual(paths("chart", ["--", "in", "out"], 2), ["in", "out"]);
  assert.throws(
    () => paths("chart", ["in", "--out"], 2),
    /Unexpected benchmark chart argument: --out\./,
  );

  assert.deepEqual(stages(["review", "final=logs/a=b.log"]), [
    { index: 0, name: "review" },
    { index: 1, name: "final", console: "logs/a=b.log" },
  ]);
  assert.throws(
    () => stages(["review", "--dry-run"]),
    /Unexpected benchmark reconcile argument: --dry-run\./,
  );
}
