import assert from "node:assert/strict";

import { TtscBenchmarkGraphClaudeStream } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphClaudeStream.ts";
import { TtscBenchmarkGraphCodexStream } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphCodexStream.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the graph benchmark counts the source reads of both agents by one
 * rule (#3908).
 *
 * 1. Print each command as a tool use of Claude Code and as an item of Codex.
 * 2. Parse both streams.
 * 3. Compare how many of the commands each sample counts as a look at source.
 *
 * @evidence contracts/testing.md#behavioral-verification Both harnesses turn the printed stream into the sample that they publish, by the functions that run here.
 * @evidence contracts/testing.md#independent-expectations The published tables put both agents side by side, so one command has one meaning. The extensions are those that Node and TypeScript give to modules.
 * @evidence contracts/testing.md#distinguishing-cases Each extension is listed outside a source folder, so that only the extension decides. A listing without source and a command that reads nothing must not count.
 * @evidence contracts/testing.md#execution-ownership The case passes the text to the parsers and starts no agent.
 */
export function test_benchmark_agents_count_the_same_source_commands(): void {
  const failures = new TestFailureLedger();
  for (const [command, count] of [
    ...["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"].map(
      (extension) => [`ls scripts/build.${extension}`, 1] as const,
    ),
    ["Get-ChildItem packages", 1],
    ["git ls-files src", 1],
    ["rg createProgram", 1],
    ["cat scripts/build.mjs", 1],
    ["ls docs", 0],
    ["git status", 0],
    ["node scripts/build.mjs", 0],
  ] as const)
    failures.row(command, () => {
      const claude = TtscBenchmarkGraphClaudeStream.parse(
        JSON.stringify({
          type: "assistant",
          message: {
            id: "a",
            content: [{ type: "tool_use", name: "Bash", input: { command } }],
          },
        }),
      );
      const codex = TtscBenchmarkGraphCodexStream.parse(
        JSON.stringify({
          type: "item.completed",
          item: { type: "command_execution", command },
        }),
        0,
      );
      assert.deepEqual(
        [claude, codex].map(({ shell, sourceTouches }) => [
          shell,
          sourceTouches,
        ]),
        [
          [1, count],
          [1, count],
        ],
      );
    });
  failures.throwIfFailed("the agents are measured by different rules");
}
