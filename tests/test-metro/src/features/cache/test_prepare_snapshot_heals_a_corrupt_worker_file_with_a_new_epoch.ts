import { assertPrepareSnapshotHealsCorruptWorkerFile } from "../../internal/metro-cache";

/**
 * Verifies the reader refuses a malformed snapshot and compaction heals it.
 *
 * A torn write from a crashed process leaves an unparseable worker file whose
 * recordings are unrecoverable. Readers must degrade to a per-run nonce while
 * it exists (unknown inputs must never alias a key), and compaction must sweep
 * it and mint a fresh epoch id so later runs stabilize instead of staying
 * nonced forever.
 *
 * 1. Accept one complete document as a worker file, then refuse text that is not a
 *    record and every document that changes one field against its rule.
 * 2. Put a malformed document in the place of a worker, the main and a recovery
 *    file, and assert two runs no longer share a key.
 * 3. Prepare again: the file is gone or rewritten, the epoch id changed, and two
 *    fresh runs share a stable key.
 *
 * @evidence contracts/testing.md#behavioral-verification readSnapshotState reads each document from disk and returns the state or undefined. For a malformed worker, main and recovery file, two getCacheKey calls differ; prepareSnapshot then removes the worker or recovery file, or rewrites the main, changes the epoch id, and two later keys are equal.
 * @evidence contracts/testing.md#independent-expectations The accepted document and every changed field are authored from the documented snapshot format. The healing expectations are literal nonce inequality, epoch change, file removal and healed equality.
 * @evidence contracts/testing.md#distinguishing-cases Each row differs from the accepted document in one field, except the two that empty the fields naming recorded files so that only the files rule can refuse. Rows cover the version, foreign fields, the files, projects, trees, accessible entries and compacted lists, the shape of native requests, both flags and the id. test_recorded_environment_reads_move_persistent_cache_keys owns environment names and test_native_predicates_survive_snapshot_compaction owns the kinds of native requests.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls readSnapshotState, prepareSnapshot and getCacheKey in-process over one temporary project, writing malformed documents with fs; no native compile, consumer install or Metro host.
 */
export const test_prepare_snapshot_heals_a_corrupt_worker_file_with_a_new_epoch =
  async () => {
    await assertPrepareSnapshotHealsCorruptWorkerFile();
  };
