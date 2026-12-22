import {
  type IProjectInputSnapshotForMerge,
  verifyProjectInputSnapshotMerge,
} from "../../../../../../utils/src/verifyProjectInputSnapshotMerge";

/**
 * Verifies the installed project-input snapshot merge against native filesystem
 * identities.
 *
 * The unit `test_project_input_snapshot_merge_follows_every_volume_rule` decides
 * the merge for every rule of a volume, on each system. Only a real volume can
 * show that its links, Windows short and case aliases, and case-sensitive
 * directories answer as that unit assumes, and `fsutil` must prepare the last
 * of these.
 *
 * 1. Merge snapshots that name one project through its physical path, a link and
 *    the available Windows aliases, in both orders.
 * 2. Require one physical identity per existing or missing entry.
 * 3. Outside macOS, require case-distinct entries and roots to stay apart.
 *
 * @evidence contracts/testing.md#behavioral-verification verifyProjectInputSnapshotMerge judges the installed operation's canonical snapshots, populations, exact paths and root refusal.
 * @evidence contracts/testing.md#independent-expectations Native realpath, links, fsutil and literal populations establish the expectations independently of the operation.
 * @evidence contracts/testing.md#distinguishing-cases Existing and missing entries, every available alias kind, reversed producers and case-distinct entries are separate rows.
 * @evidence contracts/testing.md#execution-ownership runCandidateBoundaries via installedSdkBoundaries (packaging.snapshot-merge) passes the operation its packed SDK publishes; the case starts no compiler or product host.
 * @evidence contracts/e2e.md#necessary-boundary Native aliases and per-directory case rules come from the volume, and Windows prepares them with its own programs, which a unit does not start.
 * @evidence contracts/e2e.md#shared-execution One installation serves every installed-operation case of its entry.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The population owns a fresh fixture root and removes it in finally.
 * @evidence contracts/e2e.md#preserved-coverage Keeps the native population of the unit that left when units stopped starting processes.
 */
export function case_project_input_snapshot_merge_uses_filesystem_identities(
  mergeProjectInputSnapshots: (
    projectRoot: string,
    snapshots: readonly IProjectInputSnapshotForMerge[],
  ) => IProjectInputSnapshotForMerge,
): void {
  verifyProjectInputSnapshotMerge(mergeProjectInputSnapshots);
}
