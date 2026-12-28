import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";

import { TtscBenchmarkGraphAgentLimit } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentLimit.ts";
import { TtscBenchmarkGraphAgentRoot } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentRoot.ts";
import { TtscBenchmarkGraphCodexStream } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphCodexStream.ts";
import { StartedChild } from "../../../../../packages/ttsc/src/system/process/StartedChild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies each agent of the graph benchmark ends at its limit, Codex as well as
 * Claude Code (#3909).
 *
 * 1. Read the limit of both agents without a setting, from the variable of each
 *    and from its option.
 * 2. Refuse a value that is no number of milliseconds.
 * 3. Run an agent that never ends under its default limit, and read what it
 *    printed until then as a sample of Codex.
 *
 * @evidence contracts/testing.md#behavioral-verification Both harnesses read their limit here and give it to the root that runs their agents. The root cannot be made without one.
 * @evidence contracts/testing.md#independent-expectations The README promises 900,000 ms for both agents. A sample without the end of its turn is a failed one, which the harness tries again.
 * @evidence contracts/testing.md#distinguishing-cases The variable of one agent must not reach the other. An option beats the variable, zero is no limit, and an empty variable is none at all.
 * @evidence contracts/testing.md#execution-ownership The case supplies the variables and the agent, and ends its period itself. It starts no process.
 */
export async function test_benchmark_agent_runs_have_a_limit(): Promise<void> {
  const failures = new TestFailureLedger();
  const environment = {
    TTSC_CLAUDE_RUN_TIMEOUT_MS: "1000",
    TTSC_CODEX_RUN_TIMEOUT_MS: "2000",
  };
  for (const [agent, variable, value] of [
    ["claude", "TTSC_CLAUDE_RUN_TIMEOUT_MS", 1_000],
    ["codex", "TTSC_CODEX_RUN_TIMEOUT_MS", 2_000],
  ] as const) {
    const option = `${agent}-run-timeout-ms`;
    const { read } = TtscBenchmarkGraphAgentLimit;
    failures.row(`${agent}: the limit`, () =>
      assert.deepEqual(
        [
          read(agent, {}, {}),
          read(agent, {}, { [variable]: "" }),
          read(agent, {}, environment),
          read(agent, { [option]: "3000" }, environment),
          read(agent, { [option]: "0" }, environment),
        ],
        [900_000, 900_000, value, 3_000, 0],
      ),
    );
    failures.row(`${agent}: a wrong limit`, () =>
      assert.throws(() => read(agent, { [option]: "soon" }, {}), {
        message: `--${option} must be a non-negative integer`,
      }),
    );
  }
  await failures.rowAsync("an agent that never ends", async () => {
    const agent = new AuthoredHostProcess(
      { deaf: true },
      { args: [], binary: "codex", options: {} },
    );
    const root = new TtscBenchmarkGraphAgentRoot(
      "codex",
      TtscBenchmarkGraphAgentLimit.read("codex", {}, {}),
      {
        directory: TestProject.tmpdir("agents-"),
        pid: 41,
        once: () => {},
        off: () => {},
        exit: () => {},
        runs: () => true,
        start: () =>
          StartedChild.start(() => agent as unknown as ChildProcess),
        end: (child) => {
          child.signal("SIGKILL");
          return undefined;
        },
      },
    );
    const run = root.run("codex", [], {});
    agent.stdout.write(
      JSON.stringify({
        type: "item.completed",
        item: { type: "command_execution", command: "rg createProgram" },
      }),
    );
    await expireTimer(900_000);
    const { signal, stdout } = await run;
    const { ok, shell } = TtscBenchmarkGraphCodexStream.parse(stdout, 900_000);
    assert.deepEqual([signal, shell, ok], ["SIGKILL", 1, false]);
    root.close();
  });
  failures.throwIfFailed("an agent runs without a limit");
}
