import type { InputEntry } from "./InputEntry";
import type { WatchScope } from "./WatchScope";

/**
 * The inputs the observer's next recheck wave owes, held as whole scopes and
 * single entries.
 *
 * An event can carry a native name no index knows, so it owes a recheck of
 * every input its scope covers. A checkout sends thousands of events before one
 * wave runs. Each event therefore marks its scope alone, and the wave collects
 * the scope's inputs once, as they stand when it starts (samchon/ttsc#2339).
 *
 * @evidence contracts/common.md#principled-implementation A scope already owns its current inputs, so a marked scope names what an event owes without a copy that removals must maintain.
 * @evidence contracts/common.md#clear-and-simple-design Two sets and one collecting operation; checking, reporting and timers stay with the observer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A marked scope still rechecks every input it covers. No event is dropped or matched by name.
 * @evidence contracts/common.md#meaningful-documentation The comment states why an event owes a whole scope and why its inputs are collected late.
 * @evidence contracts/portability.md#os-neutral-implementation Scopes and entries are compared as objects; no path or host fact is read.
 * @evidence contracts/performance.md#efficient-algorithms Marking a scope costs the same for any number of inputs. Taking a wave visits each input once per marked scope that covers it.
 * @evidence contracts/performance.md#reuse-equivalent-work All events of one scope before a wave share one collection.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Taking a wave empties both sets, and a removed input or closed scope leaves them at once.
 */
export function createPendingInputs() {
  const entries = new Set<InputEntry>();
  const scopes = new Set<WatchScope>();
  return {
    /** Owe one input a recheck. */
    add(entry: InputEntry): void {
      entries.add(entry);
    },

    /** Owe a recheck to every input the scope covers when the wave starts. */
    mark(scope: WatchScope): void {
      if (scope.entries.size !== 0) scopes.add(scope);
    },

    /** Forget an input the observer no longer holds. */
    remove(entry: InputEntry): void {
      entries.delete(entry);
    },

    /** Forget a scope the observer closed. */
    release(scope: WatchScope): void {
      scopes.delete(scope);
    },

    /** Whether nothing is owed. */
    empty(): boolean {
      return entries.size === 0 && scopes.size === 0;
    },

    /** Forget everything owed. */
    clear(): void {
      entries.clear();
      scopes.clear();
    },

    /** Everything owed, each input once, leaving nothing owed. */
    take(): InputEntry[] {
      const wave = new Set(entries);
      for (const scope of scopes)
        for (const entry of scope.entries) wave.add(entry);
      entries.clear();
      scopes.clear();
      return [...wave];
    },
  };
}
