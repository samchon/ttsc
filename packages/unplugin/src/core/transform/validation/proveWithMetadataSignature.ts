import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { inputMetadataEvidence } from "../inputs/inputMetadataEvidence";
import { inputMetadataSignature } from "../inputs/inputMetadataSignature";

/**
 * Outcome of one separable-metadata-signature proof attempt.
 *
 * @evidence contracts/common.md#principled-implementation Separates fast-path signature reuse from fallback replay and newly earned signature witnesses.
 * @evidence contracts/common.md#clear-and-simple-design One small immutable result carrier used by every input validator.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unreadable or non-separable inputs never report an earned signature.
 * @evidence contracts/common.md#meaningful-documentation Field comments define each returned witness.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Shape declaration only.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Shape declaration only.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Shape declaration only.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Shape declaration only.
 */
export interface MetadataSignatureProof {
  /** Pre-replay metadata evidence observed for the file, if readable. */
  readonly before: ReturnType<typeof inputMetadataEvidence>;

  /** Whether the input still matches its recorded authority. */
  readonly matched: boolean;

  /** Whether the recorded metadata signature satisfied the proof without replay. */
  readonly reused: boolean;

  /**
   * Reused or freshly bracketed separable signature, or `undefined` when
   * unearned.
   */
  readonly signature: string | undefined;
}

/**
 * Whether observed metadata evidence matches a recorded signature under the
 * separability policy.
 *
 * @evidence contracts/common.md#principled-implementation Non-strict inputs require clock separability in addition to equal metadata signatures.
 * @evidence contracts/common.md#clear-and-simple-design One shared predicate owns the fast-path signature check across all validators.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing or non-separable metadata never matches an ordinary recorded signature.
 * @evidence contracts/common.md#meaningful-documentation Prose states the separability rule.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure value comparison over already-observed metadata evidence.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constant-time field checks.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
 */
export function metadataSignatureMatches(
  before: ReturnType<typeof inputMetadataEvidence>,
  recordedSignature: string | undefined,
  allowNonSeparable = false,
): boolean {
  return (
    before !== undefined &&
    recordedSignature !== undefined &&
    (allowNonSeparable || before.separable) &&
    before.signature === recordedSignature
  );
}

/**
 * Confirm a separable pre-read signature after a successful replay so writes
 * racing the replay cannot earn a stale metadata witness.
 *
 * @evidence contracts/common.md#principled-implementation Only a separable pre-read signature confirmed unchanged after replay is earned.
 * @evidence contracts/common.md#clear-and-simple-design One helper brackets post-replay signature confirmation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Skips post-read stat when pre-read evidence was absent or non-separable.
 * @evidence contracts/common.md#meaningful-documentation Explains why post-replay confirmation is required.
 * @evidence contracts/portability.md#os-neutral-implementation Reads post-replay metadata through the supplied filesystem operations.
 * @evidence contracts/performance.md#efficient-algorithms Zero metadata syscalls when pre-read evidence is not separable; one metadata read otherwise.
 * @evidence contracts/performance.md#reuse-equivalent-work Earned signatures let sibling deliveries skip content reads while metadata and clock ordering hold.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a scalar string or undefined.
 */
export function earnSeparableMetadataSignature(
  file: string,
  filesystem: TtscTransformFilesystemOperations,
  before: ReturnType<typeof inputMetadataEvidence>,
): string | undefined {
  if (before?.separable !== true) return undefined;
  const after = inputMetadataSignature(file, filesystem);
  return after !== undefined && after === before.signature ? after : undefined;
}

/**
 * Prove one input by its recorded separable metadata signature when valid,
 * falling back to its owning content/predicate replay and re-earning a
 * bracketed signature only after a quiet, separable replay succeeds.
 *
 * @evidence contracts/common.md#principled-implementation Enforces one metadata-signature protocol across derived, external, and universal input validators: separable match plus location check on fast path, owning replay on miss, and post-replay confirmation before earning a witness.
 * @evidence contracts/common.md#clear-and-simple-design Unifies the duplicated before-evidence, fast-path match, replay fallback, and post-replay signature capture under one owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed location checks or non-separable timestamps always run replay; unreadable or missing-state replays never earn signatures when disallowed.
 * @evidence contracts/common.md#meaningful-documentation States the three-step protocol and its ownership across validators.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates all metadata reads to the supplied filesystem operations without platform assumptions.
 * @evidence contracts/performance.md#efficient-algorithms Fast-path hits perform one metadata read and skip replay and post-read confirmation; misses skip post-read confirmation when pre-read evidence is not separable or ineligible.
 * @evidence contracts/performance.md#reuse-equivalent-work Shares one protocol across every metadata-accelerated validator so valid signatures avoid repeated content reads.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a short-lived result object and retains no state.
 */
export function proveWithMetadataSignature(props: {
  allowNonSeparable?: boolean;
  canEarnSignature?: () => boolean;
  file: string;
  filesystem: TtscTransformFilesystemOperations;
  locationHolds?: () => boolean;
  recordedSignature: string | undefined;
  replay: () => boolean;
}): MetadataSignatureProof {
  const before = inputMetadataEvidence(props.file, props.filesystem);
  if (
    metadataSignatureMatches(
      before,
      props.recordedSignature,
      props.allowNonSeparable,
    ) &&
    (props.locationHolds === undefined || props.locationHolds())
  ) {
    return {
      before,
      matched: true,
      reused: true,
      signature: before!.signature,
    };
  }
  if (!props.replay()) {
    return {
      before,
      matched: false,
      reused: false,
      signature: undefined,
    };
  }
  const signature =
    props.canEarnSignature === undefined || props.canEarnSignature()
      ? earnSeparableMetadataSignature(props.file, props.filesystem, before)
      : undefined;
  return {
    before,
    matched: true,
    reused: false,
    signature,
  };
}
