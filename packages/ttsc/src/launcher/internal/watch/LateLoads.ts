/**
 * Decide whether a file that changed while a load read it asks for another
 * build (samchon/ttsc#3903).
 *
 * The change can be an edit that the load missed, or the load's own writing.
 * Nothing tells the two apart, and a load that writes such a file every time
 * would ask for builds without end. Only a few loads in a row are therefore
 * answered. A load without such a file ends the row.
 *
 * This concerns only a file that nobody followed before the load named it. The
 * watch hears a followed one, and `AsyncWatchTopology` decides its changes.
 *
 * @evidence contracts/common.md#principled-implementation An edit that a load missed needs one further load, and a load that writes changes something in every one. The length of the row tells them apart.
 * @evidence contracts/common.md#clear-and-simple-design The callers find the changed files their own way and share this count.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path or name is exempt, and the row ends only at a load that changed nothing.
 * @evidence contracts/common.md#meaningful-documentation The prose states the two origins of a change and what ends the row.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation It counts and touches no path.
 * @evidence contracts/performance.md#efficient-algorithms One comparison per load.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed that could be shared.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One number is kept.
 */
export class LateLoads {
  /** How many loads in a row changed a file. */
  private row = 0;

  /**
   * Count one load.
   *
   * @param changed Whether a file it read changed since the load began.
   * @returns Whether that change asks for another build.
   * @evidence contracts/common.md#principled-implementation The count includes the present load, so the answer is about this one.
   * @evidence contracts/common.md#clear-and-simple-design One call per load counts and answers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A load past the limit still counts, so the row does not start again by itself.
   * @evidence contracts/common.md#meaningful-documentation The prose states what is counted and what the answer means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It touches no path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One addition and one comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed that could be shared.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing more than the count.
   */
  public ask(changed: boolean): boolean {
    this.row = changed ? this.row + 1 : 0;
    return changed && this.row <= MAX_ROW;
  }
}

/** How many loads in a row are answered with another build. */
const MAX_ROW = 3;
