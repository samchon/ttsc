import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import { refreshFilesystemClockReference } from "../clock/refreshFilesystemClockReference";
import { matchesProjectWalkSnapshot } from "./matchesProjectWalkSnapshot";

/**
 * Restore the project tracker's authority by walking the project, when that
 * tracker alone lost it (samchon/ttsc#1964).
 *
 * A project tracker turns `unverified` when it hears an event it cannot
 * classify, such as one below a directory deleted before the event arrived.
 * Tools create and delete such directories under the project root while a dev
 * server runs. The tracker still hears everything after the gap, so one walk
 * that proves the recorded project state closes it. External inputs keep their
 * own trackers' proof, which the gap never touched; re-proving them with the
 * complete snapshot cost every delivery a read of each external input.
 *
 * Returns `undefined` when the re-proof does not apply: the project tracker is
 * healthy or failed, another tracker lost its authority too, or the generation
 * has no complete recorded walk. Returns `false` when the walk no longer
 * matches the record, and `true` after the walk matched and the flag was
 * cleared.
 *
 * @evidence contracts/common.md#principled-implementation An unverified tracker still hears every later event, and the walk proves the project state it covers, so clearing the flag after a matching walk restores exactly the authority the gap withdrew. Host-input and candidate authority must already hold.
 * @evidence contracts/common.md#clear-and-simple-design One operation decides applicability, mints the clock, walks and adopts the project witnesses; the walk comparison belongs to matchesProjectWalkSnapshot.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed tracker or any other lost authority keeps the complete snapshot; the flag is cleared only after a matching walk.
 * @evidence contracts/common.md#meaningful-documentation The comment names the triggering event, the authority restored, the scope left to other trackers and the three outcomes.
 * @evidence contracts/portability.md#os-neutral-implementation The walk uses the generation's filesystem view, membership policy and identity context; no platform branch exists here.
 * @evidence contracts/performance.md#efficient-algorithms Cost is one clock refresh and one project walk, proportional to project directories and declared project inputs; external inputs are not read.
 * @evidence contracts/performance.md#reuse-equivalent-work Proven project signatures and the current directory listing are adopted, so later deliveries reuse them while metadata and clock ordering hold.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Adoption replaces the directory snapshot and merges signatures into generation-owned records bounded by the project's input spellings; no handle is opened.
 */
export function reproveProjectWalkAuthority(
  /** Generation whose trackers and recorded walk decide the re-proof. */
  cached: TtscCachedProjectTransform,
): boolean | undefined {
  const project = cached.projectMutationTracker;
  const host = cached.hostInputMutationTracker;
  const candidates = cached.candidateMutationTracker;
  if (
    project === undefined ||
    project.failed ||
    project.unverified !== true ||
    host === undefined ||
    host.failed ||
    host.unverified === true ||
    candidates?.failed === true ||
    candidates?.unverified === true ||
    cached.result.type !== "success" ||
    cached.projectSnapshotComplete !== true ||
    cached.projectDirectories === undefined
  )
    return undefined;
  refreshFilesystemClockReference(
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.get(cached),
    resultFilesystem(cached.result),
  );
  const current = matchesProjectWalkSnapshot(cached);
  if (current === undefined) return false;
  const signatures = (cached.inputSignatures ??= {});
  for (const [key, signature] of Object.entries(current.provenSignatures))
    signatures[key] = signature;
  cached.projectDirectories = current.projectDirectories;
  project.unverified = false;
  return true;
}
