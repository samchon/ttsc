import type { InputObserverChange } from "./InputObserverChange";

/**
 * The changes that the observer has found and not reported yet.
 *
 * A wave yields between its slices, and an owner can register again meanwhile.
 * Its new registration was compared with the disk on its own, so what was found
 * for the earlier one is dropped. A wave that ends with an error still holds
 * here what it had found, since the conditions behind it are gone.
 *
 * @param registrations The registration in force of each owner.
 * @param includeInputs Whether a report names the changed inputs.
 * @evidence contracts/common.md#principled-implementation Each finding is kept with the registration it was made for, and only one that is still in force is reported.
 * @evidence contracts/common.md#clear-and-simple-design One operation adds and one takes. Comparing inputs and calling the consumer stay with the observer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing found is dropped but what a newer registration has answered.
 * @evidence contracts/common.md#meaningful-documentation The comment states why findings wait, and which of them expire.
 * @evidence contracts/portability.md#os-neutral-implementation Owners and inputs keep the spellings that the observer registered. No path or host fact is read.
 * @evidence contracts/performance.md#efficient-algorithms Adding visits the owners and inputs of one slice, and taking visits each owner once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Findings are effects and no computed values.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Taking empties every map.
 */
export function createFoundChanges(
  registrations: ReadonlyMap<string, object>,
  includeInputs: boolean,
) {
  const reload = new Map<string, object>();
  const invalidate = new Map<string, object>();
  const reloadInputs = new Map<string, Set<string>>();
  return {
    /** Hold what one comparison found. */
    add(change: InputObserverChange): void {
      for (const owner of change.reload) {
        const registration = registrations.get(owner)!;
        if (includeInputs) {
          let files = reloadInputs.get(owner);
          if (files === undefined || reload.get(owner) !== registration) {
            files = new Set();
            reloadInputs.set(owner, files);
          }
          for (const file of change.reloadInputs?.get(owner) ?? [])
            files.add(file);
        }
        reload.set(owner, registration);
      }
      for (const owner of change.invalidate)
        invalidate.set(owner, registrations.get(owner)!);
    },

    /** The one report of all that was found, or undefined for nothing. */
    take(): InputObserverChange | undefined {
      const reloaded = new Set<string>();
      const inputs = new Map<string, Set<string>>();
      for (const [owner, registration] of reload) {
        if (registrations.get(owner) !== registration) continue;
        reloaded.add(owner);
        const files = reloadInputs.get(owner);
        if (files !== undefined) inputs.set(owner, files);
      }
      const invalidated = new Set<string>();
      for (const [owner, registration] of invalidate)
        if (registrations.get(owner) === registration && !reloaded.has(owner))
          invalidated.add(owner);
      reload.clear();
      invalidate.clear();
      reloadInputs.clear();
      if (reloaded.size === 0 && invalidated.size === 0) return undefined;
      return {
        invalidate: invalidated,
        reload: reloaded,
        ...(includeInputs ? { reloadInputs: inputs } : {}),
      };
    },
  };
}
