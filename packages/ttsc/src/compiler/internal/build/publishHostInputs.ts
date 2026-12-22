import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type { RunBuildOptions } from "./RunBuildOptions";
import { recordHostInputs } from "./recordHostInputs";

/**
 * Hand the files a check's transform plugins read to the watch, so an edit of
 * one asks for the next check (samchon/ttsc#2429). An emit's plan reports its
 * own.
 *
 * @evidence contracts/common.md#principled-implementation Every input the host reported reaches the watch with what the host saw.
 * @evidence contracts/common.md#clear-and-simple-design The resident and the one-shot check share one step.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is inferred for a host that reports no inputs.
 * @evidence contracts/common.md#meaningful-documentation The comment states the effect and who covers an emit.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths pass through as the host reported them.
 * @evidenceExclude contracts/performance.md#efficient-algorithms One pass over the reported files.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each check reports its own observations.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record transfers to the receiver.
 */
export function publishHostInputs(
  options: Pick<RunBuildOptions, "onWorkspaceInputs">,
  result: Pick<TtscBuildResult, "hostInputs" | "hostInputHashes">,
): void {
  if (
    options.onWorkspaceInputs === undefined ||
    result.hostInputs === undefined ||
    result.hostInputs.length === 0
  )
    return;
  const inputs: Record<string, string> = {};
  recordHostInputs(inputs, result);
  options.onWorkspaceInputs(inputs);
}
