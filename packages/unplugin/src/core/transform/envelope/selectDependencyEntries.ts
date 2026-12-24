import type { ITtscCompilerTransformation } from "ttsc";

import { toProjectKey } from "../project/toProjectKey";
import type { TtscEnvelopeDerivation } from "./TtscEnvelopeDerivation";
import { createEnvelopeKeyIndex } from "./createEnvelopeKeyIndex";
import { derivationIdentity } from "./derivationIdentity";

/**
 * The dependency list the producer declared for `file`, as the producer wrote
 * it. The exact project key wins, and a per-envelope identity index finds other
 * spellings. The value is unvalidated producer data, or undefined when the
 * producer declared none.
 *
 * @evidence contracts/common.md#principled-implementation Exact project keys take precedence over a physical-identity match, for every consumer of a file's list.
 * @evidence contracts/common.md#clear-and-simple-design Finding the list is separate from resolving its entries, because change routing needs only the former.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only own entries match, so an inherited object member cannot stand for a declaration.
 * @evidence contracts/common.md#meaningful-documentation The summary states the precedence, the absent case and that the value is unvalidated.
 * @evidence contracts/portability.md#os-neutral-implementation Both lookups use the envelope's filesystem identity context.
 * @evidence contracts/performance.md#efficient-algorithms One key lookup; the first miss builds the index once, linear in the declared keys.
 * @evidence contracts/performance.md#reuse-equivalent-work Every file of the generation shares the index in the selection state.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The index refers to the producer's lists and ends with the generation state.
 */
export function selectDependencyEntries(
  state: Pick<
    TtscEnvelopeDerivation,
    "identityContext" | "identities" | "selection"
  >,
  props: { file: string; projectRoot: string },
  dependencies: ITtscCompilerTransformation.ISuccess["dependencies"],
): unknown {
  if (dependencies === undefined) return undefined;
  const key = toProjectKey(
    props.projectRoot,
    props.file,
    state.identityContext,
  );
  const exact = Object.prototype.hasOwnProperty.call(dependencies, key)
    ? dependencies[key]
    : undefined;
  if (exact !== undefined) return exact;
  const index = (state.selection.dependencyIndex ??= createEnvelopeKeyIndex(
    state,
    props.projectRoot,
    dependencies,
  ));
  return index.get(derivationIdentity(state, props.file));
}
