/**
 * Marks a resident transform answer that lists only its differences from the
 * answer named {@link base}.
 *
 * The sections of one entry per file (`typescript`, `sourceMaps`,
 * `dependencies`) hold the new or different entries, and {@link removed} lists
 * the keys that left each section. A `typescript` entry replaces its file's
 * source map too. {@link same} names the list sections, such as
 * `dependenciesComplete`, that equal the base's and were left out. Every other
 * section is complete.
 *
 * @evidence contracts/common.md#principled-implementation The record states exactly which entries the answer carries and which it leaves to the base.
 * @evidence contracts/common.md#clear-and-simple-design One record per answer describes the whole difference.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent entry is never read as removed: removal is listed.
 * @evidence contracts/common.md#meaningful-documentation The comment states how each kind of section is joined.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
 * @evidence contracts/performance.md#reuse-equivalent-work The base's entries stand for every unchanged file.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The answer owns the record.
 */
export interface ResidentTransformDelta {
  /** Name of the answer the differences are from. */
  base: string;

  /** Keys that left each section, by section name. */
  removed?: Record<string, string[]>;

  /** List sections equal to the base's. */
  same?: string[];
}
