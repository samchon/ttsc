import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentRoot } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentRoot.ts";
import type { ITtscBenchmarkGraphAgentHost } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkGraphAgentHost.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the login copies of a killed harness are removed (#3667).
 *
 * 1. Leave the roots of three harnesses behind and let one keep running.
 * 2. Sweep, or start another harness, after the others were killed.
 * 3. Check what remains beside files that belong to no harness.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner calls the sweep after a harness ended, and every harness calls it when it starts.
 * @evidence contracts/testing.md#independent-expectations A killed process cleans nothing, so another one must. A running harness still needs its login.
 * @evidence contracts/testing.md#distinguishing-cases The live root differs only in its process id. The other names and the plain file resemble a root.
 * @evidence contracts/testing.md#execution-ownership The case answers which process runs. It looks at no real process and removes from its own folder only.
 */
export function test_benchmark_agent_root_sweeps_killed_harnesses(): void {
  const directory = TestProject.tmpdir("roots-");
  const running = new Set([61, 62, 63, 64]);
  const host = (pid: number): ITtscBenchmarkGraphAgentHost => ({
    directory,
    pid,
    once: () => {},
    off: () => {},
    exit: () => {},
    runs: (id) => running.has(id),
    start: () => assert.fail("a sweep starts no agent"),
    end: () => assert.fail("a sweep ends no agent"),
  });
  const operator = TestProject.tmpdir("operator-");
  fs.writeFileSync(path.join(operator, "auth.json"), "login");
  const start = (agent: "claude" | "codex", pid: number) => {
    const root = new TtscBenchmarkGraphAgentRoot(agent, 0, host(pid));
    root.copyCredential(root.createHome("graph"), operator, "auth.json");
    return path.basename(root.path);
  };
  const foreign = [
    "ttsc-benchmark-claude-AbCdEf",
    "ttsc-benchmark-61-AbCdEf",
    "ttsc-benchmark-codex-61-AbCdEf-kept",
  ];
  for (const name of foreign) fs.mkdirSync(path.join(directory, name));
  const file = "ttsc-benchmark-codex-61-AbCdEf";
  fs.writeFileSync(path.join(directory, file), "");
  const kept = [...foreign, file];

  const [claude, codex, live] = [
    start("claude", 61),
    start("codex", 62),
    start("codex", 63),
  ];
  const left = () => fs.readdirSync(directory).sort();
  assert.deepEqual(left(), [...kept, claude, codex, live].sort());

  running.delete(61);
  TtscBenchmarkGraphAgentRoot.sweep(host(64));
  assert.deepEqual(left(), [...kept, codex, live].sort());

  running.delete(62);
  const next = start("claude", 64);
  assert.deepEqual(left(), [...kept, live, next].sort());
}
