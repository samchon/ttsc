import assert from "node:assert/strict";

import { carryTransformAttemptInputs } from "../../../../../packages/unplugin/src/core/transform/generation/carryTransformAttemptInputs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a retry starts with every dependency an earlier attempt named and
 * with the newest reported case rule.
 *
 * An attempt can prove an outside file only when it observed the file before
 * its compile. A dependency that is lost between attempts fails each of them.
 *
 * 1. Carry two known and two new dependencies, one of them twice.
 * 2. Assert their order by first appearance, and that the given values stay.
 * 3. Carry each pair of an earlier and a captured case rule.
 *
 * @evidence contracts/testing.md#behavioral-verification carryTransformAttemptInputs runs on authored attempts, and its complete answer is compared.
 * @evidence contracts/testing.md#independent-expectations The lists are written by hand. An absent report leaves the rule that was known, and an explicit one replaces it.
 * @evidence contracts/testing.md#distinguishing-cases A repeated name, two spellings of one file, an absent against an empty list, and seven pairs of rules.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on literal paths. It reads no file.
 */
export function test_a_retry_carries_the_dependencies_of_its_attempts(): void {
  const ledger = new TestFailureLedger();
  const policy = {
    excludedDirectories: [],
    inputExtensions: [".ts"],
    sources: [],
  };
  const known = ["/types/first.d.ts", "/types/second.d.ts"];
  ledger.row("new and known dependencies", () => {
    const witnessed = new Set(known);
    const dependencies = [
      "/types/second.d.ts",
      "/types/third.d.ts",
      "/types/third.d.ts",
      "/types/../types/first.d.ts",
    ];
    const given = [...dependencies];
    const carried = carryTransformAttemptInputs(witnessed, true, {
      externalDependencyInputs: dependencies,
      membershipPolicy: { ...policy, useCaseSensitiveFileNames: false },
    });
    assert.deepEqual(
      [...carried.witnessed],
      [...known, "/types/third.d.ts", "/types/../types/first.d.ts"],
    );
    assert.equal(carried.useCaseSensitiveFileNames, false);
    carried.witnessed.add("/next-attempt-only.d.ts");
    assert.deepEqual([...witnessed], known, "the earlier set stays");
    assert.deepEqual(dependencies, given, "the reported list stays");
  });
  for (const [prior, captured, expected] of [
    [undefined, undefined, undefined],
    [true, undefined, true],
    [false, undefined, false],
    [false, true, true],
    [true, false, false],
    [undefined, true, true],
    [undefined, false, false],
  ] as const)
    for (const externalDependencyInputs of [undefined, []])
      ledger.row(
        `rule ${prior} then ${captured}, ${externalDependencyInputs ? "an empty" : "no"} list`,
        () => {
          const witnessed = new Set(known);
          const carried = carryTransformAttemptInputs(witnessed, prior, {
            externalDependencyInputs,
            membershipPolicy: {
              ...policy,
              useCaseSensitiveFileNames: captured,
            },
          });
          assert.deepEqual([...carried.witnessed], known);
          assert.notEqual(carried.witnessed, witnessed);
          assert.equal(carried.useCaseSensitiveFileNames, expected);
        },
      );
  ledger.throwIfFailed("the inputs of a retry");
}
