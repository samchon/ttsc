import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { TokenUsage } from "../../../../../benchmarks/evidence/src/run/TokenUsage.ts";
import type { ITtscEvidenceBenchmarkTokenUsage } from "../../../../../benchmarks/evidence/src/structures/ITtscEvidenceBenchmarkTokenUsage.ts";

/**
 * Verifies the token counters of a thread are added, compared and read in every
 * field (#3863).
 *
 * The cost of a Goal is the rise of six counters. A rule that looks at the
 * total alone accepts two readings of different threads.
 *
 * 1. Add and subtract readings whose fields all differ.
 * 2. Lower, raise or change one field at a time, and ask the three questions.
 * 3. Read native reports that miss one counter or hold a value that is no count.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls the arithmetic that the runner, the price and the reports share.
 * @evidence contracts/testing.md#independent-expectations Every expected reading is written as numbers, and no answer is computed by the owner.
 * @evidence contracts/testing.md#distinguishing-cases Each of the six fields falls, rises and is missing once by itself.
 * @evidence contracts/testing.md#execution-ownership The case is pure and owns its values.
 */
export function test_benchmark_token_counters_only_rise(): void {
  const failures = new TestFailureLedger();
  const start = usage(100, 80, 40, 8, 20, 5);
  const end = usage(170, 130, 70, 9, 40, 11);
  const rise = usage(70, 50, 30, 1, 20, 6);

  failures.row("zero", () =>
    assert.deepEqual(TokenUsage.zero(), usage(0, 0, 0, 0, 0, 0)),
  );
  failures.row("add", () => assert.deepEqual(TokenUsage.add(start, rise), end));
  failures.row("subtract", () =>
    assert.deepEqual(TokenUsage.subtract(end, start), rise),
  );
  failures.row("no rise", () => {
    assert.deepEqual(TokenUsage.subtract(end, end), TokenUsage.zero());
    assert.equal(TokenUsage.advanced(end, end), false);
    assert.equal(TokenUsage.same(end, { ...end }), true);
  });

  for (const field of Object.keys(start) as (keyof typeof start)[]) {
    failures.row(`${field} alone falls`, () => {
      const fallen = { ...end, [field]: start[field] - 1 };
      assert.equal(TokenUsage.subtract(fallen, start), undefined);
      assert.equal(TokenUsage.advanced(fallen, start), false);
    });
    failures.row(`${field} alone rises`, () => {
      const risen = { ...start, [field]: start[field] + 1 };
      assert.equal(TokenUsage.same(risen, start), false);
      assert.equal(
        TokenUsage.advanced(risen, start),
        field === "totalTokens",
        "only the total says that a turn spent something",
      );
    });
    failures.row(`${field} is no count`, () => {
      const { [field]: _, ...missing } = start;
      for (const report of [
        missing,
        { ...start, [field]: -1 },
        { ...start, [field]: 0.5 },
        { ...start, [field]: "1" },
        { ...start, [field]: null },
      ])
        assert.equal(
          TokenUsage.read(report),
          undefined,
          JSON.stringify(report),
        );
    });
  }

  failures.row("a report with more members", () =>
    assert.deepEqual(TokenUsage.read({ ...start, modelTokens: 3 }), start),
  );
  for (const report of [undefined, null, 7, "usage", []])
    failures.row(`the report ${JSON.stringify(report)}`, () =>
      assert.equal(TokenUsage.read(report), undefined),
    );
  failures.throwIfFailed("token counters left their rule");
}

const usage = (
  totalTokens: number,
  inputTokens: number,
  cachedInputTokens: number,
  cacheWriteInputTokens: number,
  outputTokens: number,
  reasoningOutputTokens: number,
): ITtscEvidenceBenchmarkTokenUsage => ({
  totalTokens,
  inputTokens,
  cachedInputTokens,
  cacheWriteInputTokens,
  outputTokens,
  reasoningOutputTokens,
});
