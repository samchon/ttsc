import { assertCompactionDoesNotMergeALeftoverClaimedFileAgain } from "../../internal/metro-cache";

/**
 * Verifies a compaction does not merge again a claimed worker file an earlier
 * compaction merged but could not remove.
 *
 * A compaction claims each worker file by renaming it, merges it into the main
 * snapshot, and then removes it, accepting a removal that fails. On Windows a
 * process holding the file makes it fail. A leftover read as a new observation
 * would return a project that the main snapshot has forgotten since, at every
 * start until the file can be removed. The main snapshot therefore names the
 * claimed files it holds.
 *
 * 1. Prepare a snapshot, then write a valid committed main/claimed-worker pair.
 * 2. Read the retained claim and assert the state holds the main document alone.
 * 3. Prepare once more, and assert the epoch is kept and the leftover is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification With the main snapshot naming graph-inputs.worker-claimed-retained.json as compacted and that worker file left on disk, readSnapshotState returns the same epoch id without the project the file names, and the next prepareSnapshot keeps the id and the empty list and removes the leftover file.
 * @evidence contracts/testing.md#independent-expectations Expected values follow from the authored fixture: an unchanged id, an empty project list and an empty worker list after compaction, distinguishing replay of the claim from ignoring it.
 * @evidence contracts/testing.md#distinguishing-cases The listed-as-compacted claim is the only case; no new uncommitted observation is created. The fixture models post-commit residue and does not exercise a real OS unlink denial.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls readSnapshotState and prepareSnapshot in-process over files written by fs; no transformer, native compile, consumer install or Metro host.
 */
export const test_prepare_snapshot_does_not_merge_a_leftover_claimed_file_again =
  async () => {
    await assertCompactionDoesNotMergeALeftoverClaimedFileAgain();
  };
