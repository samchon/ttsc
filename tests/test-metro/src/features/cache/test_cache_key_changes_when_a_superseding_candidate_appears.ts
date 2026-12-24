import { assertCacheKeyChangesWhenSupersedingCandidateAppears } from "../../internal/metro-cache";

/**
 * Verifies that two Metro runs receive different keys when a missing,
 * higher-priority module-resolution candidate appears.
 *
 * The ordinary project walk cannot hash a file that does not exist during the
 * first run. The snapshot recorder must therefore retain the absent candidate
 * until its creation can invalidate the next run.
 *
 * 1. Record a missing candidate outside the program and one that would be a member
 *    of it during the first snapshot epoch.
 * 2. Compact the worker observation. Create an unrecorded neighbour, then the
 *    outside candidate, then the member.
 * 3. Assert that the full key ignores the neighbour and moves with each candidate,
 *    and that the static key moves with the member alone.
 *
 * @evidence contracts/testing.md#behavioral-verification A recorder records the absent paths resolved.ts and src/generated.ts, and the worker snapshot files equal exactly those two. After compaction the full fingerprint moves when either file appears, and getCacheKey moves only when the program member does.
 * @evidence contracts/testing.md#independent-expectations The authored candidate paths are compared literally against the persisted worker file list. The project includes src alone, so no walk names resolved.ts and only its record can move a key.
 * @evidence contracts/testing.md#distinguishing-cases The unrecorded neighbour separates a recorded path from any new file beside the project, and the static key separates membership from a recorded input, whose state each result's evidence proves. Every key must be reusable, so a nonce cannot stand for a moved one.
 * @evidence contracts/testing.md#execution-ownership Unit layer: drives createSnapshotRecorder, resolveProjectView, prepareSnapshot, computeProjectFingerprint and the transformer's getCacheKey in-process on a temp project; no native compile, consumer install or Metro host is involved.
 */
export const test_cache_key_changes_when_a_superseding_candidate_appears =
  async () => {
    await assertCacheKeyChangesWhenSupersedingCandidateAppears();
  };
