import assert from "node:assert/strict";

import { TtscBenchmarkGraphSerenaArgument } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphSerenaArgument.ts";

/**
 * Verifies configured Serena arguments receive the exact checkout path (#3673).
 *
 * 1. Name the checkout with characters that a replacement string expands.
 * 2. Pass both placeholders as a quoted list and as a JSON array.
 * 3. Refuse a JSON value that is no list of strings, and an empty list.
 *
 * @evidence contracts/testing.md#behavioral-verification Both harnesses start the Serena server with the arguments that this function returns.
 * @evidence contracts/testing.md#independent-expectations The server must open the checkout, so its path arrives as the operator's system spells it.
 * @evidence contracts/testing.md#distinguishing-cases An expanded `$&` would name the placeholder again. Quotes and repeated placeholders separate the two notations.
 * @evidence contracts/testing.md#execution-ownership The case passes text and starts no server.
 */
export function test_benchmark_serena_arguments_keep_the_checkout_path(): void {
  const repo = "/work/$&/$1/a b";
  const parse = (raw: string) =>
    TtscBenchmarkGraphSerenaArgument.parse(raw, repo);
  assert.deepEqual(parse("--project {repo} \"--log={cwd}/{repo}\" 'x y'"), [
    "--project",
    repo,
    `--log=${repo}/${repo}`,
    "x y",
  ]);
  assert.deepEqual(parse(' ["--project", "{cwd}", ""]'), [
    "--project",
    repo,
    "",
  ]);
  assert.throws(() => parse('["--project", 1]'), /string array/);
  assert.throws(() => parse("  "), /shell-like list/);
}
