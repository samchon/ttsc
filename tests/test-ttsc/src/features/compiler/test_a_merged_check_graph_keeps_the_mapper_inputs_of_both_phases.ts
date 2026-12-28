import assert from "node:assert/strict";

import { mergeCheckGraphs } from "../../../../../packages/ttsc/src/compiler/internal/build/appendBuildOutput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the graph of two check phases names the content mapper inputs of
 * both.
 *
 * Every output depends on these inputs. A merge that lost those of one phase
 * would keep an answer whose mapper has changed.
 *
 * 1. Merge two graphs that share one input. Require each input once, in order.
 * 2. Merge a graph that has inputs with one that names none, on either side.
 * 3. Merge two graphs without inputs, and require no list.
 *
 * @evidence contracts/testing.md#behavioral-verification The combiner that composes the check phases runs on two graphs, and the list of the result is read.
 * @evidence contracts/testing.md#independent-expectations The input names and the order of each expected list are authored literals.
 * @evidence contracts/testing.md#distinguishing-cases A shared input tells a union from a concatenation. An absent and an empty list stand on either side of a full one, and both together leave the member out.
 * @evidence contracts/testing.md#execution-ownership One in-memory unit without a process, a compiler or a file.
 */
export function test_a_merged_check_graph_keeps_the_mapper_inputs_of_both_phases(): void {
  const graph = (contentMapperInputs?: string[]) => ({
    edges: {},
    configs: [],
    globals: [],
    contentMapperInputs,
  });
  const ledger = new TestFailureLedger();
  for (const [name, left, right, expected] of [
    [
      "two lists",
      ["first", "shared"],
      ["second", "shared"],
      ["first", "shared", "second"],
    ],
    ["the first list alone", ["first"], undefined, ["first"]],
    ["the second list alone", undefined, ["second"], ["second"]],
    ["an empty second list", ["first"], [], ["first"]],
    ["an empty first list", [], ["second"], ["second"]],
  ] as [string, string[] | undefined, string[] | undefined, string[]][])
    ledger.row(name, () =>
      assert.deepEqual(
        mergeCheckGraphs(graph(left), graph(right))!.contentMapperInputs,
        expected,
      ),
    );
  ledger.row("no list", () =>
    assert.equal(
      "contentMapperInputs" in mergeCheckGraphs(graph(), graph([]))!,
      false,
    ),
  );
  ledger.throwIfFailed("a merge changed the content mapper inputs");
}
