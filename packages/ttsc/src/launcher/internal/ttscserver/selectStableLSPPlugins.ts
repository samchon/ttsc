import { witnessLSPReloadInputs } from "./witnessLSPReloadInputs";

/**
 * Load a session's plugin selection until it is known to describe one state of
 * its inputs.
 *
 * A selection holds without a second load when its proven inputs still hold
 * their proof (`capture`) and every other input it reported stood since before
 * the load began (`witnessLSPReloadInputs`). Otherwise the load is repeated and
 * the two selections are compared, as many times as `attempts` allows (#2310).
 *
 * @param props.attempts How often a selection may be loaded and confirmed.
 * @param props.witness The witness of the first load, taken before anything it
 *   reads, the project configuration included.
 * @param props.project The project directory, for the witnesses of later loads.
 * @param props.select Load one selection and ask its hosts for their inputs.
 * @param props.inputs The inputs of a selection nothing else proves.
 * @param props.capture What the session holds of a selection's proven inputs,
 *   or undefined when one of them moved.
 * @param props.confirms Whether the second selection repeats the first one, its
 *   fingerprints are still current, and no input it leaves unproven moved since
 *   the first load.
 * @returns The accepted selection with its captured inputs, or undefined when
 *   every attempt moved.
 * @evidence contracts/common.md#principled-implementation Acceptance after one load needs both the recorded proofs and unmoved remaining inputs; every doubt falls to the comparison of two complete loads.
 * @evidence contracts/common.md#clear-and-simple-design The loop owns only when to load again; loading, capturing and comparing stay with the launcher that supplies them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Exhausted attempts return undefined for the caller to report instead of accepting the last selection.
 * @evidence contracts/common.md#meaningful-documentation The prose states when one load is enough, and each parameter its role.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The loop performs no native operation of its own.
 * @evidence contracts/performance.md#efficient-algorithms One load and one capture for a stable selection; at most two loads and two captures per attempt otherwise.
 * @evidence contracts/performance.md#reuse-equivalent-work A selection whose inputs stood is not computed again to be compared with itself.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most two selections are held at once, and none after return but the accepted one.
 */
export function selectStableLSPPlugins<Selection, Inputs>(props: {
  attempts: number;
  capture(selection: Selection): Inputs | undefined;
  confirms(first: Selection, second: Selection): boolean;
  inputs(
    selection: Selection,
  ): Parameters<ReturnType<typeof witnessLSPReloadInputs>>[0];
  project: string;
  select(): Selection;
  witness: ReturnType<typeof witnessLSPReloadInputs>;
}): { inputs: Inputs; selection: Selection } | undefined {
  let stood = props.witness;
  for (let attempt = 1; attempt <= props.attempts; attempt++) {
    const selection = props.select();
    const captured = props.capture(selection);
    if (captured !== undefined && stood(props.inputs(selection)))
      return { inputs: captured, selection };
    const confirmation = props.select();
    const inputs = props.capture(confirmation);
    if (inputs !== undefined && props.confirms(selection, confirmation))
      return { inputs, selection: confirmation };
    stood = witnessLSPReloadInputs(props.project);
  }
  return undefined;
}
