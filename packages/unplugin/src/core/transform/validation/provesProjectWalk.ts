import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import type { TtscGenerationProof } from "./TtscGenerationProof";
import { matchesProjectWalkSnapshot } from "./matchesProjectWalkSnapshot";

/**
 * Whether one project walk proves the generation's membership and declared
 * project inputs, once for the deliveries of a drain round.
 *
 * A delivery without trusted notifications uses it in place of the silence that
 * proves membership otherwise (samchon/ttsc#1971). The walk's qualified
 * signatures and directory listing become the generation's, so the next walk
 * reads no content of an unchanged file.
 *
 * @evidence contracts/common.md#principled-implementation Equal listings and declared hashes prove the recorded walk, and a walk made after a round ended postdates the start of every member.
 * @evidence contracts/common.md#clear-and-simple-design One operation walks, adopts and records; matchesProjectWalkSnapshot owns the comparison.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A walk that does not match records and adopts nothing.
 * @evidence contracts/common.md#meaningful-documentation The comment states who uses the walk, what it replaces and what it leaves behind.
 * @evidence contracts/portability.md#os-neutral-implementation The walk uses the generation's filesystem view, membership policy and identity context.
 * @evidence contracts/performance.md#efficient-algorithms Cost is one project walk, proportional to project directories and declared project inputs, per round.
 * @evidence contracts/performance.md#reuse-equivalent-work Members of one round share the verdict; adopted signatures spare later walks their reads.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Adoption replaces the directory snapshot and merges signatures bounded by the project's input spellings; no handle is opened.
 */
export function provesProjectWalk(
  /** Generation with a complete recorded walk and caller-refreshed clock. */
  cached: TtscCachedProjectTransform,
  proof?: TtscGenerationProof.Transaction,
  /** Walk even when another member of the round already did. */
  fresh = false,
): boolean {
  if (!fresh && proof?.frontier?.walk === true) return true;
  const current = matchesProjectWalkSnapshot(cached);
  if (current === undefined) return false;
  const signatures = (cached.inputSignatures ??= {});
  for (const [key, signature] of Object.entries(current.provenSignatures))
    signatures[key] = signature;
  cached.projectDirectories = current.projectDirectories;
  if (proof?.frontier !== undefined) proof.frontier.walk = true;
  return true;
}
