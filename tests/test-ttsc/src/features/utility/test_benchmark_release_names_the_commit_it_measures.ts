import assert from "node:assert/strict";

import { TtscBenchmarkPerformanceRelease as Release } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceRelease.ts";

/**
 * Verifies a comparison without a known commit stops with git's reason. Its
 * table had an empty column title, or a TypeError hid why git did not start.
 *
 * 1. Answer with a commit and the line end that git prints.
 * 2. End git with an error, and refuse its start.
 *
 * @evidence contracts/testing.md#behavioral-verification The function that names the measured version for the report gets git's answer and returns the commit or throws.
 * @evidence contracts/testing.md#independent-expectations git ends with 128 outside a repository. Node reports a refused start with a null status, no output and an error.
 * @evidence contracts/testing.md#distinguishing-cases The exit code and the refused start carry their reason in different members, and both must reach the message.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored answers. git does not run.
 */
export function test_benchmark_release_names_the_commit_it_measures(): void {
  const commit = "595dc77537892646aa346429bfa2fd88ba42bd22";
  assert.equal(
    Release.candidate(() => ({ status: 0, stderr: "", stdout: `${commit}\n` })),
    commit,
  );
  assert.throws(
    () =>
      Release.candidate(() => ({
        status: 128,
        stderr: "fatal: not a git repository",
        stdout: "",
      })),
    /names no commit of the checkout: fatal: not a git repository/,
  );
  assert.throws(
    () =>
      Release.candidate(() => ({
        error: new Error("spawnSync git ENOENT"),
        status: null,
        stderr: null as unknown as string,
        stdout: null as unknown as string,
      })),
    /names no commit of the checkout: spawnSync git ENOENT/,
  );
}
