import assert from "node:assert/strict";

import { TtscBenchmarkCommandLine } from "../../../../../benchmarks/graph/src/TtscBenchmarkCommandLine.ts";

/**
 * Verifies the benchmark parser refuses what a command did not declare (#3670).
 *
 * 1. Read declared flags, values, repeated values and positional arguments.
 * 2. Mistype a flag, give one a value, and leave a value out.
 * 3. Pass a positional argument to a command that takes none.
 *
 * @evidence contracts/testing.md#behavioral-verification Every graph command reads its arguments with this function.
 * @evidence contracts/testing.md#independent-expectations A mistyped `--no-website` would publish, so the operator must see the error before any work.
 * @evidence contracts/testing.md#distinguishing-cases The accepted line holds each kind of argument and the separator of pnpm. Each refused line differs from it in one argument.
 * @evidence contracts/testing.md#execution-ownership The case passes argument lists and runs no command.
 */
export function test_benchmark_command_lines_refuse_unknown_options(): void {
  const declared = {
    flags: ["no-website"],
    positional: true,
    repeatable: ["project"],
    values: ["project", "runs"],
  };
  for (const [argv, failure] of [
    [["--no-webiste"], /unknown option --no-webiste; choose --no-website/],
    [["--run=2"], /unknown option --run;/],
    [["--no-website=1"], /--no-website takes no value/],
    [["--runs"], /--runs requires a value/],
    [["--runs="], /--runs requires a value/],
    [["--runs", "--no-website"], /--runs requires a value/],
  ] as const)
    assert.throws(
      () => TtscBenchmarkCommandLine.parse(argv, declared),
      failure,
      "a mistyped option was accepted",
    );
  assert.throws(
    () => TtscBenchmarkCommandLine.parse(["vue"]),
    /unexpected argument vue/,
  );

  const parsed = TtscBenchmarkCommandLine.parse(
    [
      "--",
      "--project=vue",
      "--no-website",
      "--project",
      "rxjs",
      "nestjs",
      "--runs=2",
    ],
    declared,
  );
  assert.deepEqual(parsed.values, { project: "vue,rxjs", runs: "2" });
  assert.deepEqual(parsed.lists, { project: ["vue", "rxjs"], runs: ["2"] });
  assert.deepEqual([...parsed.flags], ["--no-website"]);
  assert.deepEqual(parsed.positional, ["nestjs"]);
}
