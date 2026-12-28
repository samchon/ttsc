import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentCommand } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentCommand.ts";
import { TtscBenchmarkGraphFixture } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphFixture.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an agent harness installs nothing into a prepared checkout (#3918).
 *
 * Two harnesses of a suite can measure one checkout at a time. An install of
 * the one removes the modules that the other reads.
 *
 * 1. Make the command line of both harnesses, with an option left out.
 * 2. Ask for the modules of a checkout that a run without a setup measures.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner and the suite start every harness with these arguments, and both ask for the modules first.
 * @evidence contracts/testing.md#independent-expectations The caller installed the checkout. A missing install must stop the run before it is paid.
 * @evidence contracts/testing.md#distinguishing-cases The caller passes no word about an install, so only the shared rule can add it. A folder without a manifest needs no modules.
 * @evidence contracts/testing.md#execution-ownership The case makes texts and one folder, and starts nothing.
 */
export function test_benchmark_harnesses_leave_a_prepared_checkout_alone(): void {
  for (const [harness, script] of [
    ["codex", "agent-ab-codex.ts"],
    ["claude-code", "agent-ab.ts"],
  ] as const) {
    const args = TtscBenchmarkGraphAgentCommand.of("bin", harness, {
      runs: 2,
      question: undefined,
      "repo-dir": "/a b",
    });
    assert.deepEqual(args.slice(args.indexOf(path.join("bin", script))), [
      path.join("bin", script),
      "--runs=2",
      "--repo-dir=/a b",
      "--no-install=1",
    ]);
  }

  const directory = TestProject.tmpdir("graph-installed-");
  const { requireInstalled } = TtscBenchmarkGraphFixture;
  requireInstalled(directory);
  fs.writeFileSync(path.join(directory, "package.json"), "{}");
  assert.throws(() => requireInstalled(directory), {
    message: `${directory} has no node_modules; prepare it without --no-setup`,
  });
  fs.mkdirSync(path.join(directory, "node_modules"));
  requireInstalled(directory);
}
