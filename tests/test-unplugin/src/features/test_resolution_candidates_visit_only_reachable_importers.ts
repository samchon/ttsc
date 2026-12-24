import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { envelopeDerivation } from "../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../../../../packages/unplugin/src/core/transform/envelope/envelopeGraphIndexes";
import { selectResolutionCandidateInputs } from "../../../../packages/unplugin/src/core/transform/envelope/selectResolutionCandidateInputs";

/**
 * Verifies a delivery reads the resolution candidates of reachable importers
 * only.
 *
 * Every module of a program asks this, so a scan of all importers would cost
 * the square of the program.
 *
 * 1. Index a graph whose unreachable importer stands between two reachable ones.
 * 2. Select the candidates of the entry and compare the files and their order.
 * 3. Count the candidate records read.
 *
 * @evidence contracts/testing.md#behavioral-verification Count indexed candidate reads during delivery after constructing the real graph.
 * @evidence contracts/testing.md#independent-expectations Only main and dep are reachable, with dep listed first in the compiler record.
 * @evidence contracts/testing.md#distinguishing-cases The unreachable importer between them must stay untouched and the universal input must remain first. Its candidates name two realized files, which contrast with the four paths only the resolver asked for.
 * @evidence contracts/testing.md#execution-ownership The test owns the generation and observes only its candidate array.
 */
export function test_resolution_candidates_visit_only_reachable_importers(): void {
  const projectRoot = process.cwd();
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: {},
    graph: {
      edges: { "main.ts": ["dep.ts"] },
      globals: [],
      configs: [],
      candidates: {
        "dep.ts": ["dep.d.ts"],
        // Files the program holds stay realized as candidates of another.
        "other.ts": ["other.d.ts", "dep.ts", "main.ts"],
        "main.ts": ["main.d.ts"],
      },
      resolutionInputs: ["shared.json"],
    },
  };
  const state = envelopeDerivation({ projectRoot, result });
  const graph = envelopeGraphIndexes(state, { projectRoot, result });
  assert.deepEqual(
    [...graph.speculative],
    ["shared.json", "dep.d.ts", "other.d.ts", "main.d.ts"].map((file) =>
      path.resolve(file),
    ),
  );
  let visits = 0;
  const candidates = new Proxy(graph.candidates, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) ++visits;
      return Reflect.get(target, key, receiver);
    },
  });
  assert.deepEqual(
    selectResolutionCandidateInputs(
      { ...graph, candidates },
      state,
      path.resolve("main.ts"),
    ),
    ["shared.json", "dep.d.ts", "main.d.ts"].map((file) => path.resolve(file)),
  );
  assert.equal(visits, 2);
}
