import assert from "node:assert/strict";

import { TtscBenchmarkGraphWebsiteCell } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphWebsiteCell.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/**
 * Verifies a new measurement removes the mark of void token counts (#3669).
 *
 * The website tells readers not to trust the counts of a marked cell. A mark
 * that outlives them would say so of correct ones.
 *
 * 1. Replace a marked cell with a new measurement of it.
 * 2. Replace an unmarked cell with a measurement that carries a mark itself.
 *
 * @evidence contracts/testing.md#behavioral-verification Both publishers of the graph benchmark write the value that this function returns.
 * @evidence contracts/testing.md#independent-expectations The mark speaks of the old counts alone, while the setup time of a tool holds until it is measured again.
 * @evidence contracts/testing.md#distinguishing-cases A plain merge of both cells keeps the setup time and the mark. A removal after the merge loses a mark that the new cell brings.
 * @evidence contracts/testing.md#execution-ownership The case calls the function alone and starts no agent.
 */
export function test_benchmark_new_measurement_clears_the_recount_mark(): void {
  type Cell = ITtscBenchmarkGraphWebsiteAgentCell & {
    toolSetupMs?: number;
    samples?: string[];
  };
  const cell: Cell = {
    harness: "claude-code",
    tool: "codegraph",
    repo: "vue",
    model: "claude-code-opus",
  };
  const { replace } = TtscBenchmarkGraphWebsiteCell;
  const published: Cell = {
    ...cell,
    toolSetupMs: 7,
    recountIssue: 1,
    samples: ["old"],
  };
  assert.deepEqual(replace(published, { ...cell, samples: ["new"] }), {
    ...cell,
    toolSetupMs: 7,
    samples: ["new"],
  });
  assert.equal(published.recountIssue, 1, "the published cell stays as it is");

  const marked: Cell = { ...cell, recountIssue: 2 };
  assert.deepEqual(replace(cell, marked), marked);
}
