import type { ITtscCompilerTransformation } from "ttsc";

import { compilerEnvironment } from "../tsconfig/compilerEnvironment";
import { environmentInputMismatch } from "./environmentInputMismatch";

/**
 * Check plugin reads against this delivery's compiler environment.
 *
 * A plugin can declare some reads and leave others unknown. Its recorded
 * variables must still match, including names omitted from the whole digest.
 * An exception carries no plugin reads.
 *
 * @evidence contracts/common.md#principled-implementation Undeclared reads require the capture's digest in addition to every declared input.
 * @evidence contracts/common.md#clear-and-simple-design Live results and terminal errors use the same comparison before consulting disk proofs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing digests cannot authorize undeclared reads.
 * @evidence contracts/common.md#meaningful-documentation The summary explains why the digest supplements the declared variables.
 * @evidence contracts/portability.md#os-neutral-implementation Both checks use the compiler's native environment name rules.
 * @evidence contracts/performance.md#efficient-algorithms Declared reads cost a lookup per name and one Windows index for nonempty reads. Only unresolved reads need the sorted environment digest.
 * @evidence contracts/performance.md#reuse-equivalent-work Every delivery compares its own snapshot against the original captured values and digest.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No snapshot or index escapes the comparison.
 */
export function generationEnvironmentMatches(
  reads: Pick<
    ITtscCompilerTransformation.IFailure,
    "environmentInputs" | "environmentReadsUndeclared"
  >,
  wholeEnvironment: string | undefined,
  current: NodeJS.ProcessEnv,
): boolean {
  return (
    environmentInputMismatch(reads.environmentInputs, current) === undefined &&
    (reads.environmentReadsUndeclared !== true ||
      (wholeEnvironment !== undefined &&
        wholeEnvironment === compilerEnvironment.whole(current)))
  );
}
