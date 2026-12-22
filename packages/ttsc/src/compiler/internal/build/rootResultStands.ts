import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type { ResidentCheckWatchChange } from "./ResidentCheckWatchChange";

/**
 * Whether a watch cycle may repeat the root project's own last result instead
 * of checking and emitting it again.
 *
 * It may when only a delegated workspace project changed, which moves nothing
 * the root reads. An emitting cycle also needs the outputs that result
 * describes to be current, or a check that failed before any emit.
 *
 * @param props.change What started the cycle.
 * @param props.emits Whether the cycle emits.
 * @param props.generation The selection the cycle runs with.
 * @param props.root The root's last result, whether its emit wrote current
 *   outputs, and the selection it was made with.
 * @evidence contracts/common.md#principled-implementation The result is reused only for the selection that made it, a change that names no root input, and outputs known to be current.
 * @evidence contracts/common.md#clear-and-simple-design One pure predicate keeps the decision apart from the cycle that acts on it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An emit that never ran or failed is not assumed to have written its outputs.
 * @evidence contracts/common.md#meaningful-documentation The prose states the condition of each kind of cycle.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Four values are compared.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constant-time comparisons.
 * @evidence contracts/performance.md#reuse-equivalent-work It is what lets a delegated project's edit cost the root nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
 */
export function rootResultStands(props: {
  change: ResidentCheckWatchChange;
  emits: boolean;
  generation: number;
  root:
    | { emitted: boolean; generation: number; result: TtscBuildResult }
    | undefined;
}): boolean {
  const { change, emits, generation, root } = props;
  return (
    change.delegated === true &&
    root?.generation === generation &&
    (!emits || root.emitted || root.result.status !== 0)
  );
}
