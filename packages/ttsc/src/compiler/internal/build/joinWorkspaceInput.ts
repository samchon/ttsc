import { MOVED_WORKSPACE_INPUT } from "./MOVED_WORKSPACE_INPUT";

/**
 * Add what one reader saw at a path to a record that another reader of the same
 * build may have filled already.
 *
 * Two readers that disagree saw the path before and after an edit, so the build
 * used both states. The record then holds an observation that no path has, and
 * the comparison with the present state finds the edit, also after the file got
 * its first text back (samchon/ttsc#2506).
 *
 * Readers look at different sides of a path. The side that tells more stays: a
 * listing, then a digest, then a physical path, then a bare kind.
 *
 * @param inputs The record that grows.
 * @param file The observed path.
 * @param observed What the reader saw, as `observeWorkspaceInput` spells it, or
 *   undefined when the path may have changed since it was read.
 * @evidence contracts/common.md#principled-implementation Only observations of the same side, or a kind that a listing or digest rules out, can contradict each other.
 * @evidence contracts/common.md#clear-and-simple-design One rule serves every place that merges the observations of a build.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A contradiction is kept instead of being decided for one reader.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a contradiction means and which side stays.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are literal keys and no native operation runs.
 * @evidence contracts/performance.md#efficient-algorithms One lookup and one comparison of two strings.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed that could be shared.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the record.
 */
export function joinWorkspaceInput(
  inputs: Record<string, string>,
  file: string,
  observed: string = MOVED_WORKSPACE_INPUT,
): void {
  const held = inputs[file];
  if (held === undefined || observed === MOVED_WORKSPACE_INPUT) {
    inputs[file] = observed;
    return;
  }
  if (held === observed || held === MOVED_WORKSPACE_INPUT) return;
  const [more, less] =
    side(observed) < side(held) ? [observed, held] : [held, observed];
  const kind = KINDS[side(more)];
  inputs[file] =
    side(more) === side(less) ||
    (kind !== undefined && side(less) === SIDES.length && less !== kind)
      ? MOVED_WORKSPACE_INPUT
      : more;
}

/** The sides of a path, the one that tells most first; a kind has no prefix. */
const SIDES = ["entries:", "sha256:", "realpath:"];

/** The kind that a listing and a digest imply. */
const KINDS: readonly (string | undefined)[] = ["directory", "file"];

function side(observed: string): number {
  const index = SIDES.findIndex((prefix) => observed.startsWith(prefix));
  return index === -1 ? SIDES.length : index;
}
