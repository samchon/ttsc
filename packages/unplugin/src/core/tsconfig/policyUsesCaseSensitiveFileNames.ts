import { compilerUsesCaseSensitiveFileNames } from "ttsc/tsconfig";

import type { ITtscProjectMembershipPolicy } from "./ITtscProjectMembershipPolicy";

/**
 * Whether a membership policy matches root specs case-sensitively.
 *
 * A supplied compiler answer wins, including false. Before a report is
 * available, compilerUsesCaseSensitiveFileNames approximates the answer from
 * the policy root's plugin-cache location, or the current directory when that
 * root is unknown. That physical-root proxy does not observe the executable and
 * can disagree under different directory capabilities or native spelling
 * mappings. Capture replaces it with an available report and refuses a walk
 * primed under a different answer before retrying.
 *
 * One policy keeps one prediction, so every file matched against it follows the
 * same rule. Matching asks with every module, and each prediction searches for
 * the cache folder again.
 *
 * @param policy The membership policy, which its producers never change.
 * @param predict What approximates the answer, which a caller can observe.
 * @evidence contracts/common.md#principled-implementation
 *   A supplied policy wins; an absent answer delegates to the shared native
 *   cache-root approximation. The wrapper does not certify that proxy as the
 *   executable's actual comparison rule.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One resolver owns reported-versus-predicted precedence for root matching,
 *   and the prediction's lifetime, so no caller keeps an answer of its own.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   A supplied compiler flag governs matching, independently of native path
 *   grammar. The fallback delegates actual cache-root selection and probing to
 *   compilerUsesCaseSensitiveFileNames, including its documented platform and
 *   proxy limitations; no source-directory OS label establishes case policy.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The shared approximation remains explicitly provisional; a later differing
 *   envelope is handled by the generation owner rather than hidden.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose distinguishes supplied and approximate answers, unknown-root
 *   fallback, report-driven retry and the prediction's lifetime, with both
 *   arguments documented.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A supplied boolean returns immediately. The first prediction of a policy
 *   pays the native cache placement: default discovery may visit ancestors and
 *   manifest/layout entries before root setup and lookup. A later question is
 *   one map lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Supplied policy data needs no probe. A prediction is shared by the
 *   questions of one immutable policy object; producers replace the policy when
 *   its configuration changes, and a compiler's report arrives in a policy of
 *   its own, so neither meets an older prediction.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   One boolean per live policy, held weakly. No handle or timer is acquired.
 */
export function policyUsesCaseSensitiveFileNames(
  policy: ITtscProjectMembershipPolicy,
  predict: typeof compilerUsesCaseSensitiveFileNames = compilerUsesCaseSensitiveFileNames,
): boolean {
  if (policy.useCaseSensitiveFileNames !== undefined)
    return policy.useCaseSensitiveFileNames;
  let predicted = PREDICTED.get(policy);
  if (predicted === undefined) {
    predicted = predict({
      projectRoot: policy.rootFileSpecs?.root?.path ?? process.cwd(),
    });
    PREDICTED.set(policy, predicted);
  }
  return predicted;
}

/** The prediction each policy without a compiler's answer is matched by. */
const PREDICTED = new WeakMap<ITtscProjectMembershipPolicy, boolean>();
