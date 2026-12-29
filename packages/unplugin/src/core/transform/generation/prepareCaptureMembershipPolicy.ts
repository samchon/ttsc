import path from "node:path";
import { compilerUsesCaseSensitiveFileNames } from "ttsc/tsconfig";

import type { ITtscProjectMembershipPolicy } from "../../tsconfig/ITtscProjectMembershipPolicy";
import { mergeMembershipPolicyOverlay } from "../../tsconfig/mergeMembershipPolicyOverlay";
import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { refreshFilesystemClockReference } from "../clock/refreshFilesystemClockReference";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import type { TtscCompilerMembershipHint } from "./TtscCompilerMembershipHint";
import { inheritedProjectWalkProof } from "./inheritedProjectWalkProof";
import { primeCompilerMembership } from "./primeCompilerMembership";

/**
 * Derive the pre-compile membership policy, case-sensitivity rule, and
 * inherited predecessor walk proof for one transform capture attempt.
 *
 * Merges the caller's compiler-options overlay over the project's own tsconfig
 * policy, primes any previously learned compiler membership hint, selects the
 * case policy from the prior compiler report or provisional environment
 * approximation, and refreshes the filesystem clock reference when reusing
 * predecessor signatures.
 *
 * @evidence contracts/common.md#principled-implementation Anchors relative overlay paths at the project's own tsconfig directory and refreshes the clock reference before admitting inherited predecessor signatures.
 * @evidence contracts/common.md#clear-and-simple-design Separates pre-compile membership priming and predecessor-signature qualification from the main capture orchestration in `captureTransformGeneration`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Provisional case policy remains refutable by the actual compiler report; inherited signatures are never admitted without refreshing the clock reference.
 * @evidence contracts/common.md#meaningful-documentation Explains overlay anchoring, provisional case sensitivity, and clock-reference preconditions.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates case-sensitivity probing to `compilerUsesCaseSensitiveFileNames` and path operations to `path.dirname`.
 * @evidence contracts/performance.md#efficient-algorithms Constant policy merge and optional single clock-reference refresh when a predecessor proof qualifies.
 * @evidence contracts/performance.md#reuse-equivalent-work Qualifies predecessor walk hashes and signatures for reuse in the pre-compile project snapshot.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns transient policy and inherited-proof references owned by the capture attempt.
 */
export function prepareCaptureMembershipPolicy(props: {
  clockReferenceDirectory: string | undefined;
  compilerEnvironment: NodeJS.ProcessEnv;
  compilerMembership?: TtscCompilerMembershipHint;
  compilerOptions: Record<string, unknown>;
  filesystem: TtscTransformFilesystemOperations;
  membershipPolicy: ITtscProjectMembershipPolicy;
  predecessor?: TtscCachedProjectTransform;
  projectRoot: string;
  scratchDirectory: string;
  tsconfig: string;
  useCaseSensitiveFileNames?: boolean;
}): {
  inherited: ReturnType<typeof inheritedProjectWalkProof>;
  membershipPrimer: ReturnType<typeof primeCompilerMembership>;
  mergedPolicy: ITtscProjectMembershipPolicy;
  primedPolicy: ITtscProjectMembershipPolicy & {
    useCaseSensitiveFileNames: boolean;
  };
} {
  const membershipPrimer = primeCompilerMembership(
    mergeMembershipPolicyOverlay(
      props.membershipPolicy,
      props.compilerOptions,
      path.dirname(props.tsconfig),
    ),
    props.compilerMembership,
  );
  const mergedPolicy = membershipPrimer.policy;
  const primedPolicy: ITtscProjectMembershipPolicy & {
    useCaseSensitiveFileNames: boolean;
  } = {
    ...mergedPolicy,
    useCaseSensitiveFileNames:
      props.useCaseSensitiveFileNames ??
      compilerUsesCaseSensitiveFileNames({
        env: props.compilerEnvironment,
        projectRoot: props.projectRoot,
      }),
  };
  const inherited = inheritedProjectWalkProof(
    props.predecessor,
    props.projectRoot,
    primedPolicy.useCaseSensitiveFileNames,
  );
  if (inherited !== undefined)
    refreshFilesystemClockReference(
      props.clockReferenceDirectory ?? props.scratchDirectory,
      props.filesystem,
      props.projectRoot,
    );
  return { inherited, membershipPrimer, mergedPolicy, primedPolicy };
}
