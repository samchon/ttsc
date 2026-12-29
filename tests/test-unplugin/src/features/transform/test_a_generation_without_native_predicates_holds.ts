import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { nativeInputPredicatesHold } from "../../../../../packages/unplugin/src/core/transform/validation/nativeInputPredicatesHold";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a generation that recorded no native predicate passes their proof
 * without a look at the project.
 *
 * Every admission asks this question first. A refusal here would compile a
 * valid generation again on each delivery.
 *
 * 1. Ask for a generation without a graph, one with an empty list of predicates
 *    and one whose observation is of the older form.
 * 2. Ask for one with a predicate that no longer holds.
 *
 * @evidence contracts/testing.md#behavioral-verification nativeInputPredicatesHold answers for authored generations.
 * @evidence contracts/testing.md#independent-expectations Nothing recorded is nothing to prove. The older form names a kind of entry, which another proof compares.
 * @evidence contracts/testing.md#distinguishing-cases Three generations without a predicate against one whose recorded folder is absent. The generation has only the fields the answer may use.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The project root names a path that does not exist, and no compiler runs.
 */
export function test_a_generation_without_native_predicates_holds(): void {
  const ledger = new TestFailureLedger();
  type Observations = NonNullable<
    ITtscCompilerTransformation.IReferenceGraph["inputObservations"]
  >;
  for (const [name, observations, holds] of [
    ["no graph", undefined, true],
    ["no predicate", { "config.json": { nativePredicates: [] } }, true],
    ["an observation of the older form", { a: { stat: "file" } }, true],
    [
      "a predicate that does not hold",
      {
        a: {
          nativePredicates: [
            {
              version: 1,
              kind: "directory",
              digest: "0".repeat(64),
              identityStable: true,
              realpath: null,
              scope: "cache",
            },
          ],
        },
      },
      false,
    ],
  ] as [string, Observations | undefined, boolean][])
    ledger.row(name, () => {
      const cached = {
        projectRoot: path.resolve("/absent/ttsc-native-predicates"),
        result: {
          type: "success",
          typescript: {},
          ...(observations === undefined
            ? {}
            : {
                graph: {
                  configs: [],
                  edges: {},
                  globals: [],
                  inputObservations: observations,
                },
              }),
        },
      } as unknown as TtscCachedProjectTransform;
      assert.equal(nativeInputPredicatesHold(cached), holds);
    });
  ledger.throwIfFailed("the proof of native predicates");
}
