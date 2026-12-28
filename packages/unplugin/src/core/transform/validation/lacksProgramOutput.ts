import { containsProjectRootFile } from "../../tsconfig/containsProjectRootFile";
import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { createEnvelopeKeyIndex } from "../envelope/createEnvelopeKeyIndex";
import { envelopeDerivation } from "../envelope/envelopeDerivation";

/**
 * Whether a module lies outside the program a successful generation compiled:
 * the config does not select it as a root file and the envelope holds no output
 * for it.
 *
 * Such a module's bytes cannot change an output the compiler did not produce,
 * so its delivery depends on the program alone. A failed envelope never
 * qualifies, since its missing outputs say nothing about membership.
 *
 * @evidence contracts/common.md#principled-implementation Only a successful envelope's absent output combined with the compiler's root selection, `exclude` included, classifies a module as outside the program; any recorded baseline is the caller's prior question.
 * @evidence contracts/common.md#clear-and-simple-design One predicate is shared by pass sharing and source admission instead of two copies of the output-index lookup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failure envelopes and modules that the config selects never qualify, so an absent output cannot hide a failed or partial compile.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the classification and why a failed envelope is excluded.
 * @evidence contracts/portability.md#os-neutral-implementation Root selection uses the recorded compiler membership policy and the result filesystem's platform; the output index resolves native identities.
 * @evidence contracts/performance.md#efficient-algorithms Root selection scans the policy's patterns; the first query builds an O(K) output identity index that later queries reuse.
 * @evidence contracts/performance.md#reuse-equivalent-work The output index is stored once in the generation's derivation state and shared with every caller.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The index belongs to the generation's derivation state and is collected with it; the predicate retains nothing else.
 */
export function lacksProgramOutput(
  /** Generation whose envelope and membership policy are consulted. */
  cached: TtscCachedProjectTransform,
  /** Delivered module's native spelling. */
  file: string,
  /** The module's identity key in the generation's identity context. */
  identity: string,
): boolean {
  if (
    cached.result.type !== "success" ||
    containsProjectRootFile(
      file,
      cached.membershipPolicy,
      resultFilesystem(cached.result).platform,
    )
  )
    return false;
  const result = cached.result;
  const state = envelopeDerivation(cached);
  const outputs = (state.outputIndex ??= createEnvelopeKeyIndex(
    state,
    cached.projectRoot,
    Object.fromEntries(
      Object.keys(result.typescript).map((entry) => [entry, entry]),
    ),
  ));
  return !outputs.has(identity);
}
