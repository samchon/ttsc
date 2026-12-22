import path from "node:path";

import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";

/**
 * What differs between the recorded inputs of two generations of one project.
 *
 * A module delivered from the older generation is stale when a differing input
 * reaches it, whether or not a watcher has reported the change yet.
 *
 * A routing config that only the newer generation has does not differ. It
 * joined with the first module it routed, so it routed none delivered before.
 *
 * @returns `files`, the resolved native paths of the inputs whose state differs
 *   or that only one generation has, and `membership`, whether the project's
 *   root files differ. A root file that appeared or vanished is one of `files`
 *   too, so the flag matters only to a caller that cannot ask both generations
 *   what a file reaches.
 * @evidence contracts/common.md#principled-implementation The two generations' own recorded states decide, not the order in which native events arrive.
 * @evidence contracts/common.md#clear-and-simple-design One comparison per input; which modules an input reaches is the generation's matcher's answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An input present on one side only counts as differing, except where its kind proves that no delivered module depended on it.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a difference means for a delivered module and who needs the membership flag.
 * @evidence contracts/portability.md#os-neutral-implementation Paths resolve through the native path module and compare in their registered spelling.
 * @evidence contracts/performance.md#efficient-algorithms One map for each generation and one pass over the newer. States shared by reference compare at once, others by their few members.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Two generations are compared once, when the newer is registered.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The maps are local to the call.
 */
export function differingWatchInputs(
  previous: readonly TtscWatchInput[],
  next: readonly TtscWatchInput[],
): { files: Set<string>; membership: boolean } {
  const { digest, states: before } = recorded(previous);
  const current = recorded(next);
  const files = new Set<string>();
  const routing = new Set(
    next.filter((input) => input.routes === true).map((input) => input.file),
  );
  for (const [file, evidence] of current.states) {
    if (
      before.has(file)
        ? !equal(before.get(file), evidence)
        : !routing.has(file)
    )
      files.add(path.resolve(file));
    before.delete(file);
  }
  for (const file of before.keys()) files.add(path.resolve(file));
  return {
    files,
    membership:
      digest !== undefined &&
      current.digest !== undefined &&
      digest !== current.digest,
  };
}

/**
 * The membership digest of a generation, and the state of its other inputs by
 * path. The project root carries the membership and can be a folder the
 * compiler looked in as well, so the two never share a map.
 */
function recorded(inputs: readonly TtscWatchInput[]): {
  digest: string | undefined;
  states: Map<string, TtscWatchInput["evidence"]>;
} {
  let digest: string | undefined;
  const states = new Map<string, TtscWatchInput["evidence"]>();
  for (const { evidence, file } of inputs)
    if (evidence?.state?.codec === "membership") digest = evidence.state.digest;
    else states.set(file, evidence);
  return { digest, states };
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
