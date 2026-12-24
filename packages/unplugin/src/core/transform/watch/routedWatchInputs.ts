import type { TtscWatchInput } from "./TtscWatchInput";
import type { TtscWatchSelection } from "./TtscWatchSelection";
import { selectionInputs } from "./selectionInputs";

/**
 * The configs that routed a delivery's file, the selected one included, each
 * with the state the routing was decided from.
 *
 * A selection that carries no such state, as one built outside the transform
 * coordinator, is observed now.
 *
 * @param selection The delivery's project selection.
 * @evidence contracts/common.md#principled-implementation The state seen while routing is the only one that shows a later edit; reading now is the fallback for a selection that kept none.
 * @evidence contracts/common.md#clear-and-simple-design Successful, failed and rejected deliveries share one definition of their routing inputs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The selected config is always listed, with an empty discovery history too.
 * @evidence contracts/common.md#meaningful-documentation The summary states whose state is returned and when it is read here.
 * @evidence contracts/portability.md#os-neutral-implementation Paths keep the native spelling the selection resolved.
 * @evidence contracts/performance.md#efficient-algorithms A carried state costs nothing; otherwise each distinct config is read once.
 * @evidence contracts/performance.md#reuse-equivalent-work The coordinator's observation serves every notification of the delivery.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function routedWatchInputs(
  selection: TtscWatchSelection,
): readonly TtscWatchInput[] {
  return (
    selection.inputs ??
    selectionInputs(
      [...new Set([...selection.consulted, selection.tsconfig])],
      selection.filesystem,
      (input) => input,
    )
  );
}
