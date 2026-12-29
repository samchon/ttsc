import { assertCacheKeyChangesWhenSupersedingCandidateAppears } from "../../internal/metro-cache";

/**
 * Verifies that two Metro runs receive different keys when a missing,
 * higher-priority module-resolution candidate appears.
 *
 * A file that joins the program can affect every module. One that only a
 * resolution consulted belongs to the evidence of the results that did, and
 * must not cost the others their cache.
 *
 * 1. Key a project whose two candidates are absent.
 * 2. Create the candidate outside the program and require the same key.
 * 3. Create the candidate that the program includes and require another key, then
 *    remove it and require the first one.
 *
 * @evidence contracts/testing.md#behavioral-verification The real getCacheKey runs over a prepared temporary project whose files appear and disappear on disk.
 * @evidence contracts/testing.md#independent-expectations The project includes src alone, so src/generated.ts is a member and resolved.ts is not.
 * @evidence contracts/testing.md#distinguishing-cases A candidate outside the program contrasts with one that becomes a member and leaves again. Every key must repeat, so a nonce cannot stand for a moved one. test_evidence_cache_stores_fail_closed owns the results that consulted the outside candidate.
 * @evidence contracts/testing.md#execution-ownership Unit layer: drives prepareSnapshot and the transformer's getCacheKey in-process on a temp project; no native compile, consumer install or Metro host is involved.
 */
export const test_cache_key_changes_when_a_superseding_candidate_appears =
  async () => {
    await assertCacheKeyChangesWhenSupersedingCandidateAppears();
  };
