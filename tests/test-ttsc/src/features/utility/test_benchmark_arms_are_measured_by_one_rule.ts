import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { TtscBenchmarkGraph } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraph.ts";
import { TtscBenchmarkGraphArms } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphArms.ts";
import type { ITtscBenchmarkAgentSample } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkAgentSample.ts";

/**
 * Verifies the arms of a graph cell are measured in one way for every agent
 * (#3934).
 *
 * 1. Measure two runs of both arms one after the other, and read the prompts.
 * 2. Let attempts fail, and count how often each one is repeated.
 * 3. Hold the answers of three runs, and count how many are asked at once.
 * 4. Compare the medians of both arms, with and without a price.
 *
 * @evidence contracts/testing.md#behavioral-verification Both harnesses collect their samples and print their comparison through these two functions.
 * @evidence contracts/testing.md#independent-expectations The samples are written by hand, and the medians and shares follow from them by mental arithmetic.
 * @evidence contracts/testing.md#distinguishing-cases A graph run without a call of its tool is a failure, and the same baseline run is none. A graph run that failed for another reason keeps it. A failed sample must not move a median. The last failed attempt stays in the report.
 * @evidence contracts/testing.md#execution-ownership The case answers in place of the agent and starts nothing.
 */
export async function test_benchmark_arms_are_measured_by_one_rule(): Promise<void> {
  const failures = new TestFailureLedger();
  const provenance = { promptId: "zod-common-v1", questionSha256: "digest" };
  const measure = (
    props: Partial<TtscBenchmarkGraphArms.IProps> &
      Pick<TtscBenchmarkGraphArms.IProps, "answer">,
  ) =>
    TtscBenchmarkGraphArms.measure({
      arms: ["baseline", "graph"],
      runs: 1,
      retries: 0,
      concurrency: 1,
      question: "Why?",
      provenance,
      say: () => {},
      ...props,
    });

  await failures.rowAsync("every run of every arm", async () => {
    const attempts: TtscBenchmarkGraphArms.IAttempt[] = [];
    const samples = await measure({
      runs: 2,
      answer: async (attempt) => {
        attempts.push(attempt);
        return sample({ graph: attempt.arm === "graph" ? 1 : 0 });
      },
    });
    const baseline = `Why?\n\n${TtscBenchmarkGraph.GROUNDING}`;
    const graph = `Why?\n\n${TtscBenchmarkGraph.TOOL_NUDGE}`;
    assert.deepEqual(attempts, [
      { arm: "baseline", run: 1, prompt: baseline },
      { arm: "baseline", run: 2, prompt: baseline },
      { arm: "graph", run: 1, prompt: graph },
      { arm: "graph", run: 2, prompt: graph },
    ]);
    assert.deepEqual(samples, {
      baseline: [1, 2].map((run) => ({
        ...sample({}),
        ...provenance,
        run,
        attempts: 1,
      })),
      graph: [1, 2].map((run) => ({
        ...sample({ graph: 1 }),
        ...provenance,
        run,
        attempts: 1,
      })),
    });
  });

  await failures.rowAsync("an attempt that fails once", async () => {
    const answers = [
      sample({ ok: false, tokens: 0, error: "overloaded" }),
      sample({ cost: 0.5 }),
    ];
    const lines: string[] = [];
    const samples = await measure({
      arms: ["baseline"],
      retries: 4,
      answer: async () => answers.shift()!,
      say: (line) => lines.push(line),
    });
    assert.deepEqual(
      samples.baseline.map(({ attempts, ok }) => [attempts, ok]),
      [[2, true]],
    );
    assert.deepEqual(samples.graph, []);
    assert.equal(lines.length, 2);
    assert.match(lines[0]!, /\[FAILED\] overloaded retrying \(1\/4\)$/);
    assert.match(lines[1]!, /\$0\.500, 100 tok, .*\[running \$0\.50\]$/);
  });

  await failures.rowAsync("a graph run that never asks its tool", async () => {
    let asked = 0;
    const samples = await measure({
      arms: ["graph"],
      retries: 2,
      answer: async () => {
        ++asked;
        return sample({});
      },
    });
    assert.equal(asked, 3);
    assert.deepEqual(
      samples.graph.map(({ attempts, error, ok }) => [attempts, error, ok]),
      [
        [
          3,
          "graph arm never called the MCP; the model answered from the shell",
          false,
        ],
      ],
    );
  });

  await failures.rowAsync("a graph run with a reason of its own", async () => {
    const { graph } = await measure({
      arms: ["graph"],
      answer: async () => sample({ ok: false, error: "overloaded" }),
    });
    assert.deepEqual(
      graph.map(({ attempts, error, ok }) => [attempts, error, ok]),
      [[1, "overloaded", false]],
    );
  });

  for (const [concurrency, expected] of [
    [1, 1],
    [2, 2],
    [Infinity, 3],
  ] as const)
    await failures.rowAsync(`${concurrency} at once`, async () => {
      let running = 0;
      let most = 0;
      const samples = await measure({
        arms: ["baseline"],
        runs: 3,
        concurrency,
        answer: async () => {
          most = Math.max(most, ++running);
          await new Promise<void>((resolve) => setImmediate(resolve));
          --running;
          return sample({});
        },
      });
      assert.equal(most, expected);
      assert.equal(samples.baseline.length, 3);
    });

  failures.row("a comparison without a price", () =>
    assert.deepEqual(
      TtscBenchmarkGraphArms.compare(["baseline", "graph"], {
        baseline: [
          sample({ tokens: 100, tools: 4, durMs: 10_000 }),
          sample({ tokens: 200, tools: 8, durMs: 20_000 }),
          sample({ tokens: 300, tools: 9, durMs: 90_000 }),
          sample({ tokens: 9_000, tools: 90, durMs: 1, ok: false }),
        ],
        graph: [sample({ tokens: 50, tools: 10, durMs: 5_000, graph: 1 })],
      }),
      [
        "  tokens       baseline 200  ->  graph 50 (75%)",
        "  tool calls   baseline 8  ->  graph 10 (-25%)",
        "  wall time    baseline 20s  ->  graph 5s (75%)",
      ],
    ),
  );
  failures.row("one arm with a price", () =>
    assert.deepEqual(
      TtscBenchmarkGraphArms.compare(["graph"], {
        baseline: [],
        graph: [sample({ cost: 0.25, graph: 1 })],
      }),
      [
        "  tokens       graph 100",
        "  tool calls   graph 1",
        "  cost         graph $0.250",
        "  wall time    graph 1s",
      ],
    ),
  );
  failures.throwIfFailed("the arms are measured in another way");
}

function sample(
  overrides: Partial<ITtscBenchmarkAgentSample>,
): ITtscBenchmarkAgentSample {
  return {
    tokens: 100,
    tools: 1,
    shell: 1,
    web: 0,
    graph: 0,
    shellCommands: [],
    durMs: 1_000,
    ok: true,
    answer: "Because.",
    error: "",
    ...overrides,
  };
}
