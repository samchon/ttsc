import assert from "node:assert/strict";

import { analyzeBenchmarkTraces } from "../../internal/analyzeBenchmarkTraces";

/**
 * Verifies the trace analyzer sees the calls of every graph tool (#3680).
 *
 * 1. Record one call of each graph tool that the benchmark compares.
 * 2. Record a file read, a search and a web call beside them.
 * 3. Compare the number of calls in each lane.
 *
 * @evidence contracts/testing.md#behavioral-verification The command sorts the recorded calls into the lanes that a maintainer compares.
 * @evidence contracts/testing.md#independent-expectations The benchmark names four graph tools, so four of the seven calls belong to the graph lane.
 * @evidence contracts/testing.md#distinguishing-cases Serena and codebase-memory have no graph in their names. The other calls must stay in their own lanes.
 * @evidence contracts/testing.md#execution-ownership The analyzer runs in a thread with its own arguments and reads a temporary folder.
 */
export async function test_benchmark_trace_analysis_sees_every_comparator(): Promise<void> {
  const { graph } = await analyzeBenchmarkTraces({
    "graph-run-1": [
      {
        type: "assistant",
        message: {
          id: "a",
          content: [
            "mcp__ttsc-graph__inspect_typescript_graph",
            "mcp__codegraph__codegraph_explore",
            "mcp__codebase-memory-mcp__search_code",
            "mcp__serena__find_symbol",
            "Read",
            "Grep",
            "WebFetch",
          ].map((name) => ({ type: "tool_use", name, input: {} })),
        },
      },
    ],
  });
  assert.deepEqual(
    graph!.medianByLane,
    { graph: 4, read: 1, search: 1, shell: 0, other: 1 },
    "a comparator's calls are missing from the graph lane",
  );
}
