import assert from "node:assert/strict";

import { CaseReceipts } from "../../../../utils/src/CaseReceipts";

/**
 * Verifies required IDs settle before a cell reports coverage.
 *
 * 1. Pause a callback and verify the cell rejects its unsettled receipt.
 * 2. Settle, skip and duplicate cases, then verify the actual ledger.
 * 3. Reject missing cases, unexpected skips and all-skipped cells.
 *
 * @evidence contracts/testing.md#behavioral-verification Uses the real case ledger with awaited in-process callbacks. It observes the same verification and outcome hooks used by the candidate boundary entry.
 * @evidence contracts/testing.md#independent-expectations The authored plan, held Promise, specific skip reasons and thrown object establish independently expected outcomes and failure identity.
 * @evidence contracts/testing.md#distinguishing-cases Positive settlement, permitted and required skips, malformed skip outcomes, early verification, asynchronous rejection, unknown and duplicate execution, missing ID, unqualified false and zero work produce distinct outcomes.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc unit runner discovers this export under features. No compiler, installer, host or filesystem scenario is involved.
 */
export async function test_case_receipts_require_observed_outcomes(): Promise<void> {
  const check = (receipt: CaseReceipts, messages: string[]) => {
    assert.throws(
      () => receipt.verify(),
      (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(
          error.errors.map((failure: Error) => failure.message),
          messages,
        );
        return true;
      },
    );
  };
  const entered = Promise.withResolvers<void>();
  const outcomes: CaseReceipts.Receipt[] = [];
  const receipts = new CaseReceipts({
    expected: [
      { id: "change" },
      { id: "physical-alias", skipReason: "alias unavailable" },
      { id: "runtime", skipReason: "unsupported host", skipRequired: true },
    ],
    observe: (outcome) => outcomes.push(outcome),
  });
  const applying = receipts.run("change", () => entered.promise);
  assert.deepEqual(outcomes, []);
  check(receipts, [
    "change: has not settled",
    "physical-alias: did not run",
    "runtime: did not run",
    "No selected case passed",
  ]);
  entered.resolve();
  await applying;
  await receipts.run("physical-alias", () => ({ skip: "alias unavailable" }));
  receipts.skip("runtime", "unsupported host");
  receipts.verify();
  assert.deepEqual(
    outcomes.map(({ id, status }) => [id, status]),
    [
      ["change", "returned"],
      ["physical-alias", "skipped"],
      ["runtime", "skipped"],
    ],
  );
  await receipts.run("change", () => assert.fail("duplicate callback entered"));
  await receipts.run("unknown", () =>
    assert.fail("unexpected callback entered"),
  );
  check(receipts, ["Duplicate execution: change", "Unexpected case: unknown"]);
  assert.equal(outcomes.length, 3);

  const original = { detail: "authored asynchronous failure" };
  const invalid = new CaseReceipts({
    expected: [
      { id: "reject" },
      { id: "false", skipReason: "missing capability" },
      { id: "missed" },
      { id: "unexpected-skip", skipReason: "allowed reason" },
      { id: "required-skip", skipReason: "unavailable", skipRequired: true },
      { id: "independent" },
    ],
  });
  await invalid.run("reject", () => Promise.reject(original));
  await invalid.run("false", () => false);
  invalid.skip("unexpected-skip", "different reason");
  await invalid.run("required-skip", () => undefined);
  await invalid.run("independent", () => undefined);
  assert.throws(
    () => invalid.verify(),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(
        error.errors.map((failure: Error) => failure.message),
        [
          "reject: callback failed",
          "false: callback failed",
          "missed: did not run",
          "unexpected-skip: unplanned skip: different reason",
          "required-skip: expected skip: unavailable",
        ],
      );
      assert.equal(error.errors[0].cause, original);
      assert.equal(
        error.errors[1].cause.message,
        "Callback returned false without an observed reason",
      );
      return true;
    },
  );

  const malformedOutcomes: CaseReceipts.Receipt[] = [];
  const malformed = new CaseReceipts({
    expected: [
      { id: "missing-reason" },
      { id: "blank-reason" },
      { id: "pass" },
    ],
    observe: (outcome) => malformedOutcomes.push(outcome),
  });
  await malformed.run("missing-reason", () => ({}) as { skip: string });
  malformed.skip("blank-reason", " ");
  await malformed.run("pass", () => undefined);
  check(malformed, [
    "missing-reason: callback failed",
    "blank-reason: callback failed",
  ]);
  assert.deepEqual(
    malformedOutcomes.map(({ status }) => status),
    ["failed", "failed", "returned"],
  );

  const skipped = new CaseReceipts({
    expected: [{ id: "native", skipReason: "backend unavailable" }],
  });
  skipped.skip("native", "backend unavailable");
  check(skipped, ["No selected case passed"]);
  check(new CaseReceipts({ expected: [] }), ["No selected case passed"]);
  assert.throws(
    () => new CaseReceipts({ expected: [{ id: "same" }, { id: "same" }] }),
    /Duplicate case in coverage plan: same/,
  );
}
