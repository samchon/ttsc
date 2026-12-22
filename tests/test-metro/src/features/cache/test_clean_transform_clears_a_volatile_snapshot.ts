import { assertVolatileSnapshotWithdrawsTheFullKeyUntilCleared } from "../../internal/metro-cache";

/**
 * Verifies a recorded volatile declaration withdraws the full fingerprint and
 * not Metro's static key, until a clean worker clears it.
 *
 * No file fingerprint can represent a volatile output's non-file inputs. The
 * full fingerprint has nothing else to refuse it with. Metro's static key has:
 * the result's own evidence keeps it out of the cache stores. A nonce there
 * would make every ordinary module miss at every start.
 *
 * 1. Record one worker's volatile declaration, and assert the full fingerprint is
 *    a nonce before and after compaction while the static key stays.
 * 2. Record another worker's transform, whose inputs all lie inside the project
 *    walk, then compact again.
 * 3. Assert the mark clears and both keys are reusable.
 *
 * @evidence contracts/testing.md#behavioral-verification The real recorder, prepareSnapshot, computeProjectFingerprint and getCacheKey run over one temporary project; assertions read the persisted volatile flag, the nonce prefix and exact static key equality.
 * @evidence contracts/testing.md#independent-expectations The sources never change, so an equal static key and a full digest are the only correct answers without a volatile record. The nonce follows from the full key having no per-result refusal.
 * @evidence contracts/testing.md#distinguishing-cases Covers an uncompacted declaration, a compacted one and its clearing by a clean transform, each in both key modes. test_cache_reuses_unaffected_modules_across_restarts owns the stores that refuse the volatile result.
 * @evidence contracts/testing.md#execution-ownership Unit layer: models two workers at the recorder boundary in-process; no native compile, consumer install or Metro host.
 */
export const test_clean_transform_clears_a_volatile_snapshot = async () => {
  await assertVolatileSnapshotWithdrawsTheFullKeyUntilCleared();
};
