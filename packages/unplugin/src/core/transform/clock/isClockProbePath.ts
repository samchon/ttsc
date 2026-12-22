/**
 * Whether a watch event names a clock probe or its directory in an
 * installation's private directory (`projectClockDirectory`).
 *
 * A recursive watch on the project root hears each probe write. Classifying it
 * would cost native identity checks on every delivery, could withdraw a
 * tracker's authority, and would make an observer recheck inputs whose check
 * writes again, as ttsc's own cache writes once did (samchon/ttsc#1952). No
 * compiler input can lie there.
 *
 * @evidence contracts/common.md#principled-implementation The private layout and the probe prefix belong to this adapter, so a name below them identifies its own write without asking the filesystem.
 * @evidence contracts/common.md#clear-and-simple-design One lexical test serves trackers and observers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Other names in the private directory, compiler scratch among them, are still classified.
 * @evidence contracts/common.md#meaningful-documentation The comment states what hearing the probe would cost.
 * @evidence contracts/portability.md#os-neutral-implementation Both separators are accepted, and the layout's names are compared as this adapter creates them.
 * @evidence contracts/performance.md#efficient-algorithms One anchored pattern over the event's path text, without filesystem access.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A constant-cost text test has nothing to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained or acquired.
 */
export function isClockProbePath(
  /** Absolute or relative event path in either separator grammar. */
  file: string,
): boolean {
  return CLOCK_PROBE_PATH.test(file);
}

const CLOCK_PROBE_PATH =
  /[\\/]\.cache[\\/]ttsc[\\/]temp[\\/]ttsc-clock-\d+(?:-[0-9a-f]+)*(?:[\\/]clock-reference[^\\/]*)?$/;
