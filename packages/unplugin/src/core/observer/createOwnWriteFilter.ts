import { pathIsWithin } from "../transform/filesystem/pathIsWithin";
import type { InputEntry } from "./InputEntry";

/**
 * Decides whether an event names one of ttsc's own writes: a path inside a
 * directory ttsc writes for the project that holds no registered input.
 *
 * Proving a plugin source writes there, so hearing it would recheck every
 * input, and each recheck would write again (samchon/ttsc#1952). One plugin
 * build writes thousands of files there. Whether a directory holds an input is
 * therefore decided once and kept until the registered inputs change
 * (samchon/ttsc#2339).
 *
 * @param inputs The registered inputs, read when a directory is first asked
 *   about.
 * @evidence contracts/common.md#principled-implementation An answer depends on the directory and the registered inputs alone, and the owner of the inputs says when they change.
 * @evidence contracts/common.md#clear-and-simple-design One map from directory to answer and one operation that drops it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A directory holding an input is never passed over, so no input's own event is lost.
 * @evidence contracts/common.md#meaningful-documentation The comment states the loop these writes would cause and why the answer is kept.
 * @evidence contracts/portability.md#os-neutral-implementation Containment is lexical through native path rules, and an input is compared under both of its spellings.
 * @evidence contracts/performance.md#efficient-algorithms An event compares its path with the few written directories. The inputs are visited once per directory and change of the inputs.
 * @evidence contracts/performance.md#reuse-equivalent-work Every event below one directory shares its answer until the inputs change.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most one answer per written directory is retained, until the inputs change.
 */
export function createOwnWriteFilter(inputs: () => Iterable<InputEntry>) {
  const holding = new Map<string, boolean>();
  const holds = (directory: string): boolean => {
    for (const { file, physical } of inputs())
      if (
        pathIsWithin(file, directory) ||
        (physical !== undefined && pathIsWithin(physical, directory))
      )
        return true;
    return false;
  };
  return {
    /** Drop the answers, because an input or one of its spellings changed. */
    inputsChanged(): void {
      holding.clear();
    },

    /** Whether `file` lies in one of `directories` and that one holds no input. */
    passesOver(directories: readonly string[], file: string): boolean {
      const directory = directories.find((own) => pathIsWithin(file, own));
      if (directory === undefined) return false;
      let answer = holding.get(directory);
      if (answer === undefined) {
        answer = holds(directory);
        holding.set(directory, answer);
      }
      return !answer;
    },
  };
}
