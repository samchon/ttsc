/**
 * Keep what the unit guard refused, per case.
 *
 * `refuse` throws, and also records the deed for the runner: product code that
 * catches the error must not turn the refusal into an ordinary fallback. A deed
 * is a phrase such as `start go env`. `enter` opens a case and returns the
 * function that lists its refused deeds; `onRefused` hears of each as it
 * happens, because the case may wait for what was refused.
 *
 * @evidence contracts/common.md#principled-implementation The record is made where the deed is refused, so no handler between it and the runner can lose it.
 * @evidence contracts/common.md#clear-and-simple-design One closure scopes every kind of refusal to the open case; each guard only recognizes its own deeds.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal always throws and fails its case, even when the caller swallows the error.
 * @evidence contracts/common.md#meaningful-documentation States why a refusal is recorded as well as thrown and what a deed looks like.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The record holds text and asks the system nothing.
 * @evidence contracts/performance.md#efficient-algorithms A refusal costs one append.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every refusal belongs to the case that caused it; none is shared.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Refusals are kept for the open case only and dropped when the next one opens.
 */
export function createUnitRefusals(): {
  enter(name: string, onRefused?: () => void): () => readonly string[];
  refuse(deed: string): never;
} {
  let current = "";
  let refusals: string[] = [];
  let announce: (() => void) | undefined;
  return {
    enter: (name, onRefused) => {
      current = name;
      const own: string[] = [];
      refusals = own;
      announce = onRefused;
      return () => own;
    },
    refuse: (deed) => {
      refusals.push(deed);
      announce?.();
      throw new Error(`A unit case must not ${deed}: ${current}`);
    },
  };
}
