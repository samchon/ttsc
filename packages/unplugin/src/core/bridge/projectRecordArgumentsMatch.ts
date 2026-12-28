import { EnvironmentInputDigests } from "ttsc/internal/compiler-input";

import { captureCompilerArguments } from "../transform/tsconfig/captureCompilerArguments";
import { compilerEnvironment } from "../transform/tsconfig/compilerEnvironment";
import { resolveCompilerEnvironment } from "../transform/tsconfig/resolveCompilerEnvironment";
import type { TtscProjectRecord } from "./TtscProjectRecord";

/**
 * Require a record's captured invocation to match the current host context.
 *
 * A supplied identity describes the active adapter's explicit override too.
 * Generic detached readers instead replay the recorded override against current
 * inheritance. Older records lack that authority and require a new delivery.
 * Every environment variable the generation's plugins read must also still have
 * its recorded value, or stay unset, in the current compiler environment: the
 * record stands for output those reads produced. The record holds a digest of
 * each value.
 *
 * @evidence contracts/common.md#principled-implementation Recorded effective arguments must match the active context or a current derivation using the recorded override, and recorded environment reads must hold in the current compiler environment; absent witnesses never certify unknown prior arguments.
 * @evidence contracts/common.md#clear-and-simple-design One predicate serves detached proof and watching bridge admission before filesystem evidence can authorize host cache restoration.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed inherited transport declines reuse rather than restoring a result compiled under different permission, and a changed environment read is not excused by matching argument transport.
 * @evidence contracts/common.md#meaningful-documentation Native prose states active versus generic comparison, environment reads and legacy migration.
 * @evidence contracts/portability.md#os-neutral-implementation The shared environment owner applies native Windows name selection and preserves argv/cwd spelling without platform guesses; recorded reads compare under the same native name rule.
 * @evidence contracts/performance.md#efficient-algorithms An active identity with no environment obligations needs only a scalar comparison. All other checks share one snapshot. Only undeclared reads require sorting and hashing the whole environment.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Current inheritance is observed on each generic proof; no prior environment verdict is retained.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only call-local environment/encoding data is allocated; the record owner retains the witness.
 */
export function projectRecordArgumentsMatch(
  record: TtscProjectRecord,
  currentIdentity?: string,
): boolean {
  const witness = record.compilerArguments;
  if (witness === undefined) return false;
  if (currentIdentity !== undefined) {
    if (witness.identity !== currentIdentity) return false;
    if (
      record.environmentInputs === undefined &&
      witness.wholeEnvironment === undefined
    )
      return true;
  }
  try {
    const current = resolveCompilerEnvironment(witness.runExternalCode);
    return (
      (currentIdentity !== undefined ||
        witness.identity === captureCompilerArguments(current).identity) &&
      (record.environmentInputs === undefined ||
        EnvironmentInputDigests.restore(record.environmentInputs, current) !==
          undefined) &&
      (witness.wholeEnvironment === undefined ||
        witness.wholeEnvironment === compilerEnvironment.whole(current))
    );
  } catch {
    return false;
  }
}
