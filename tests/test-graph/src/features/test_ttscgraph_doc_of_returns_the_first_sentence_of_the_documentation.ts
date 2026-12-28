import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { runDetails } from "../../../../packages/graph/src/server/runDetails";
import { createSceneGraph } from "../internal/resolverGraph";

/**
 * Verifies details shows the first sentence of the documentation that the
 * producer gave a declaration, and nothing else.
 *
 * The rest of a long comment would crowd the answer, and a sentence cut at a
 * period inside a number or a name would say something else.
 *
 * 1. Give declarations one sentence, several, none that ends, one with a period
 *    inside a word, one that starts with a period and one over 200 characters.
 * 2. Ask details for each, and for declarations without documentation.
 *
 * @evidence contracts/testing.md#behavioral-verification The real runDetails over the real memory index answers for one declaration at a time, and its `doc` is compared.
 * @evidence contracts/testing.md#independent-expectations Each expected sentence is a literal read off the given text: a period ends a sentence before whitespace or at the end, and 200 characters are shown at most.
 * @evidence contracts/testing.md#distinguishing-cases Every row changes one property of the text. An absent and an empty text must leave the field out instead of an empty one.
 * @evidence contracts/testing.md#execution-ownership An exported unit entry over in-process graph memory. Which comment documents a declaration is decided by the producer and proven by its own Go case.
 */
export function test_ttscgraph_doc_of_returns_the_first_sentence_of_the_documentation(): void {
  const ledger = new TestFailureLedger();
  for (const [label, doc, expected] of [
    ["one sentence", "Parses the input.", "Parses the input."],
    ["two sentences", "Loads the config. Then more.", "Loads the config."],
    ["no period", "Does things", "Does things"],
    ["a period in a word", "Reads v1.2 of a.ts. Next.", "Reads v1.2 of a.ts."],
    ["a period in front", ". starts oddly", ". starts oddly"],
    ["200 characters", "a".repeat(200), "a".repeat(200)],
    ["201 characters", "a".repeat(201), `${"a".repeat(200)}…`],
    ["an empty text", "", undefined],
    ["no text", undefined, undefined],
  ] as const)
    ledger.row(label, () => {
      const graph = createSceneGraph({
        nodes: [["src/a.ts#a:function", doc === undefined ? {} : { doc }]],
      });
      const [node] = runDetails(graph, { type: "details", handles: ["a"] })
        .result.nodes;
      assert.equal(node?.name, "a");
      assert.equal(node.doc, expected);
      assert.equal("doc" in node, expected !== undefined);
    });
  ledger.throwIfFailed("the documentation of a declaration");
}
