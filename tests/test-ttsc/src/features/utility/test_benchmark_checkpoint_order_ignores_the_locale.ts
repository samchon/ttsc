import assert from "node:assert/strict";

import { EvidenceBenchmarkCheckpoint } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkCheckpoint.ts";

/**
 * Verifies a checkpoint is hashed in one order on every machine (#3704).
 *
 * 1. Sort names of both letter cases and of two scripts.
 * 2. Sort two spellings of one accented name from both directions.
 *
 * @evidence contracts/testing.md#behavioral-verification The hash of a checkpoint reads each folder in the order of this comparison.
 * @evidence contracts/testing.md#independent-expectations The English collation puts Latin letters before Hangul and lowercase before uppercase. The Korean one puts Hangul first.
 * @evidence contracts/testing.md#distinguishing-cases A code-unit order would put `B` before `a` and change retained hashes. The two spellings are equal for every collation, so only a second rule orders them.
 * @evidence contracts/testing.md#execution-ownership The case sorts literal names and reads no folder.
 */
export function test_benchmark_checkpoint_order_ignores_the_locale(): void {
  const sort = (names: string[]): string[] =>
    names.sort(EvidenceBenchmarkCheckpoint.compareNames);
  const expected = ["a.ts", "A.ts", "B.ts", "c.ts", "\uac00.ts"];
  assert.deepEqual(sort([...expected].reverse()), expected);

  const composed = "caf\u00e9.ts";
  const decomposed = "cafe\u0301.ts";
  assert.deepEqual(sort([composed, decomposed]), [decomposed, composed]);
  assert.deepEqual(sort([decomposed, composed]), [decomposed, composed]);
  assert.equal(EvidenceBenchmarkCheckpoint.compareNames("a", "a"), 0);
}
