import path from "node:path";

import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";

/**
 * The inputs whose recorded state differs between two generations of one
 * project, an input only one of them has included.
 *
 * A module delivered from the older generation is stale when such an input
 * reaches it, whether or not a watcher has reported the change yet.
 *
 * @returns Resolved native paths, or `undefined` when the project's root-file
 *   membership differs, which names no input.
 * @evidence contracts/common.md#principled-implementation The two generations' own recorded states decide, not the order in which native events arrive.
 * @evidence contracts/common.md#clear-and-simple-design One comparison per input; which modules an input reaches is the generation's matcher's answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Inputs present on one side only count as differing instead of being skipped.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a difference means for a delivered module and why membership is separate.
 * @evidence contracts/portability.md#os-neutral-implementation Paths resolve through the native path module and compare in their registered spelling.
 * @evidence contracts/performance.md#efficient-algorithms One map over the older inputs and one pass over the newer. States shared by reference compare at once, others by their few members.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Two generations are compared once, when the newer is registered.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The map is local to the call.
 */
export function differingWatchInputs(
  previous: readonly TtscWatchInput[],
  next: readonly TtscWatchInput[],
): Set<string> | undefined {
  const before = new Map(previous.map((input) => [input.file, input.evidence]));
  const differing = new Set<string>();
  let membership = false;
  for (const { evidence, file } of next) {
    const known = before.has(file);
    const prior = before.get(file);
    before.delete(file);
    if (evidence?.state?.codec === "membership") {
      membership ||=
        prior?.state?.codec === "membership" &&
        prior.state.digest !== evidence.state.digest;
      continue;
    }
    if (!known || !equal(prior, evidence)) differing.add(path.resolve(file));
  }
  for (const [file, evidence] of before)
    if (evidence?.state?.codec !== "membership")
      differing.add(path.resolve(file));
  return membership ? undefined : differing;
}

/** Whether two JSON-like values agree, an undefined member being an absent one. */
function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null
  )
    return false;
  const one = left as Record<string, unknown>;
  const other = right as Record<string, unknown>;
  return [...new Set([...Object.keys(one), ...Object.keys(other)])].every(
    (key) => equal(one[key], other[key]),
  );
}
