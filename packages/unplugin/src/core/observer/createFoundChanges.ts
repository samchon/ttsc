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
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing found is dropped but what a newer registration has answered, or what no owner waits for any more.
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
    /**
     * Hold what one comparison found, or a report that was not taken.
     *
     * The consumer can forget its owners or register them again before it
     * refuses a report. That report still belongs to the registrations it was
     * made for, and only those that are still in force are told again.
     *
     * @param change What was found.
     * @param found The registrations it was found for.
     */
    add(
      change: InputObserverChange,
      found: ReadonlyMap<string, object> = registrations,
    ): void {
      const inForce = (owner: string): object | undefined => {
        const registration = found.get(owner);
        return registration === registrations.get(owner)
          ? registration
          : undefined;
      };
      for (const owner of change.reload) {
        const registration = inForce(owner);
        if (registration === undefined) continue;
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
      for (const owner of change.invalidate) {
        const registration = inForce(owner);
        if (registration !== undefined) invalidate.set(owner, registration);
      }
    },

    /**
     * The one report of all that was found, with the registrations it was found
     * for, or undefined for nothing.
     */
    take():
      | { change: InputObserverChange; found: ReadonlyMap<string, object> }
      | undefined {
      const found = new Map<string, object>();
      const reloaded = new Set<string>();
      const inputs = new Map<string, Set<string>>();
      for (const [owner, registration] of reload) {
        if (registrations.get(owner) !== registration) continue;
        found.set(owner, registration);
        reloaded.add(owner);
        const files = reloadInputs.get(owner);
        if (files !== undefined) inputs.set(owner, files);
      }
      const invalidated = new Set<string>();
      for (const [owner, registration] of invalidate)
        if (registrations.get(owner) === registration && !reloaded.has(owner)) {
          found.set(owner, registration);
          invalidated.add(owner);
        }
      reload.clear();
      invalidate.clear();
      reloadInputs.clear();
      if (found.size === 0) return undefined;
      return {
        change: {
          invalidate: invalidated,
          reload: reloaded,
          ...(includeInputs ? { reloadInputs: inputs } : {}),
        },
        found,
      };
    },
  };
}
