import assert from "node:assert/strict";

import { TtscBenchmarkGraphAgentModel } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentModel.ts";
import { TtscBenchmarkGraphAgentSample } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentSample.ts";
import { TtscBenchmarkGraphWebsiteCell } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphWebsiteCell.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the rules by which a measured cell reaches the website (#3911).
 *
 * The runner, the suite and the publisher write the same file. A rule that one
 * of them reads differently publishes another number for the same run.
 *
 * 1. Publish an arm with good, failed, empty and unreadable samples.
 * 2. Name models by alias, by version and by size.
 * 3. Add a cell, remeasure it, and offer it again with fewer samples.
 *
 * @evidence contracts/testing.md#behavioral-verification All three programs write the values that these functions return.
 * @evidence contracts/testing.md#independent-expectations The names are those of the published cells, and a failed run or one without tokens measured nothing.
 * @evidence contracts/testing.md#distinguishing-cases A private text of a sample must not reach the website. The thinner cell differs in one arm only.
 * @evidence contracts/testing.md#execution-ownership The case passes authored values. It reads no report and starts no agent.
 */
export function test_benchmark_publishers_share_the_rules_of_a_cell(): void {
  const ledger = new TestFailureLedger();

  ledger.row("publishes the counters of measured samples only", () => {
    const good = { tokens: 10, tools: 0, cost: 0.5, run: 2 };
    assert.deepEqual(
      TtscBenchmarkGraphAgentSample.publish({
        baseline: [
          { ...good, ok: true, answer: "private", shellCommands: ["ls"] },
          { ...good, ok: false },
          { ...good, tokens: 0 },
          { ...good, tools: "3" },
          null,
        ],
      }),
      { baseline: [good], graph: [] },
    );
    assert.deepEqual(TtscBenchmarkGraphAgentSample.publish(undefined), {
      baseline: [],
      graph: [],
    });
  });

  const names: [model: string, label: string, version: string | undefined][] = [
    ["sonnet", "claude-code-sonnet", undefined],
    ["claude-sonnet-5", "claude-code-sonnet", "claude-sonnet-5"],
    ["opus", "claude-code-opus", undefined],
    ["claude-opus-4-8", "claude-code-opus", "claude-opus-4-8"],
    ["gpt-5.5", "codex-gpt", "gpt-5.5"],
    ["gpt-5.4-mini", "codex-gpt-mini", "gpt-5.4-mini"],
    ["gpt-5.6-terra", "codex-gpt-terra", "gpt-5.6-terra"],
  ];
  for (const [model, label, version] of names)
    ledger.row(`names ${model}`, () => {
      assert.equal(TtscBenchmarkGraphAgentModel.label(model), label);
      assert.equal(TtscBenchmarkGraphAgentModel.versionId(model), version);
    });

  ledger.row("replaces a cell unless one arm would lose samples", () => {
    const cell = (
      baseline: number,
      graph: number,
      metadata: Record<string, unknown> = {},
    ): ITtscBenchmarkGraphWebsiteAgentCell.IStored => ({
      harness: "codex",
      tool: "codegraph",
      repo: "vue",
      model: "codex-gpt",
      samples: {
        baseline: Array<unknown>(baseline).fill({ tokens: 1 }),
        graph: Array<unknown>(graph).fill({ tokens: 1 }),
      },
      ...metadata,
    });
    const other = cell(1, 1, { promptId: "vue-common-v1" });
    const cells: ITtscBenchmarkGraphWebsiteAgentCell.IStored[] = [other];
    const { upsert } = TtscBenchmarkGraphWebsiteCell;

    upsert(cells, cell(2, 2, { toolSetupMs: 7, recountIssue: 1 }));
    assert.equal(cells.length, 2, "another prompt is another cell");

    upsert(cells, cell(3, 1));
    upsert(cells, cell(1, 3));
    assert.deepEqual(cells, [
      other,
      cell(2, 2, { toolSetupMs: 7, recountIssue: 1 }),
    ]);

    upsert(cells, cell(2, 3));
    assert.deepEqual(cells, [other, cell(2, 3, { toolSetupMs: 7 })]);
  });

  ledger.throwIfFailed("the shared rules of a published cell differ");
}
