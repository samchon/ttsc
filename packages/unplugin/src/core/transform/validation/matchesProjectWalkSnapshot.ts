import { GenerationAuthority } from "../cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { declaredProjectInputKeys } from "../envelope/declaredProjectInputKeys";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { collectProjectInputSnapshot } from "../project/collectProjectInputSnapshot";
import { sameHashes } from "./sameHashes";
import { sameProjectDirectories } from "./sameProjectDirectories";
import { walkSnapshotComplete } from "./walkSnapshotComplete";

/**
 * Walk the project and return the current snapshot when it still matches the
 * generation's recorded membership and declared input content, or `undefined`
 * when it does not.
 *
 * The walk is the project half of the recorded state: the directory signatures
 * and the file-key universe prove membership, and the declared keys' hashes
 * prove content. A created, deleted or renamed program file therefore fails the
 * match without any watcher. External inputs are outside this proof.
 *
 * The caller refreshes the generation's clock reference first, so a reused
 * signature stands for content only against a reference minted since any
 * rollback. The caller also adopts the returned witnesses, because only it
 * knows whether the rest of its proof succeeded.
 *
 * @evidence contracts/common.md#principled-implementation The recorded directory signatures and file-key universe are the membership the compile ran under, so equal listings and declared hashes prove the walk without notifications.
 * @evidence contracts/common.md#clear-and-simple-design One owner compares the project walk, shared by the complete snapshot and by the project tracker's re-proof; adoption stays with each caller's aggregate decision.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is skipped on a watcher's word: every listing and declared hash is read or proven by a qualified signature.
 * @evidence contracts/common.md#meaningful-documentation The comment states what the walk proves, what it leaves out and the clock precondition the caller owns.
 * @evidence contracts/portability.md#os-neutral-implementation The recorded membership policy and identity context qualify the native walk; no OS case rule is assumed.
 * @evidence contracts/performance.md#efficient-algorithms One native walk lists every project directory; declared keys bound content work to recorded inputs, and qualified signatures skip their reads. Cost follows project directories and declared inputs, not external inputs.
 * @evidence contracts/performance.md#reuse-equivalent-work Recorded hashes and signatures qualified against the caller's clock stand for unchanged content; nothing is shared across calls here.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned snapshot is transient; this function retains nothing and opens no handle.
 */
export function matchesProjectWalkSnapshot(
  /** Generation with a complete recorded walk and caller-refreshed clock. */
  cached: TtscCachedProjectTransform,
): ReturnType<typeof collectProjectInputSnapshot> | undefined {
  if (
    !GenerationAuthority.isReusable(cached) ||
    cached.projectDirectories === undefined
  )
    return undefined;
  const state = envelopeDerivation(cached);
  const declaredInputs = declaredProjectInputKeys(state, cached);
  const current = collectProjectInputSnapshot(
    cached.projectRoot,
    state.identityContext,
    resultFilesystem(cached.result),
    cached.inputSignatures === undefined
      ? undefined
      : { hashes: cached.inputHashes, signatures: cached.inputSignatures },
    {
      // Judge membership by the rule the compile ran under, and read only the
      // inputs this comparison actually consults.
      declaredKeys: declaredInputs,
      policy: cached.membershipPolicy,
    },
  );
  return walkSnapshotComplete(current, declaredInputs) &&
    sameProjectDirectories(
      cached.projectDirectories,
      current.projectDirectories,
    ) &&
    sameHashes(cached.inputHashes, current.hashes, declaredInputs)
    ? current
    : undefined;
}
