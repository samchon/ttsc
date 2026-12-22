/**
 * Internal controls for Go object-cache maintenance.
 *
 * Sizes are bytes and ages are milliseconds. Omitted controls use the owned
 * Go-cache retention policy; the clock can be supplied by the invoking owner.
 * Recent age selects a target-sized cohort with the collector's mtime
 * allowance, rather than protecting every recent file. This type imposes no
 * finite-number, range or ordering validation.
 *
 * @evidence contracts/common.md#principled-implementation Trigger and target sizes are separate from recent-file protection and the current clock, preserving the collector's independent decisions.
 * @evidence contracts/common.md#clear-and-simple-design One option record supplies overrides to the existing selected-root collector; omitted fields retain its defaults rather than selecting a different maintenance implementation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supplied limits and time are ordinary inputs; production does not detect tests or fabricate object sizes to meet an expected result.
 * @evidence contracts/common.md#meaningful-documentation Owning prose states byte/millisecond units, defaults, cohort scope and numeric-validation limits; members distinguish interval bypass from build-lease safety and recent-age eligibility from a retention guarantee.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation This type declaration describes a data shape only; it opens no file, builds no path and branches on no platform.
 */
export interface IGoBuildCachePruneOptions {
  /** Ignore the interval marker; build-lease exclusion still applies. */
  force?: boolean;

  /**
   * Whether the caller just added objects. A cache whose last pass is recent is
   * then measured, and collected when it is over `maxBytes`.
   */
  grown?: boolean;

  /** Size that triggers LRU pruning. */
  maxBytes?: number;

  /** Size to prune toward once the ceiling is crossed. */
  targetBytes?: number;

  /** Current wall-clock time in milliseconds since the Unix epoch. */
  now?: number;

  /**
   * Told each time the collector resolves its root, measures one bucket or takes
   * a snapshot of all objects, for a caller that measures its work.
   *
   * @evidence contracts/common.md#principled-implementation Resolving the root is the first work a pass that is not due must avoid, and reading a bucket the work an unchanged one must, so their counts are the measure.
   * @evidence contracts/common.md#clear-and-simple-design One callback names the step and carries nothing else.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The callback reports work and cannot change what the collector does.
   * @evidence contracts/common.md#meaningful-documentation The comment states when it is called and for whom.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only and holds no resource.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only; the collector owns the strategy it reports.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The step names carry no operating system interface.
   */
  onWork?: (work: "resolve" | "measure" | "snapshot") => void;

  /** Recent-age threshold for cohort selection, with the mtime allowance added. */
  protectedAgeMs?: number;

  /**
   * Removes one object; throws when the system refuses, `fs.rmSync` by default.
   *
   * @evidence contracts/common.md#principled-implementation Whether an object is gone decides the remaining size, and only the removal itself can tell.
   * @evidence contracts/common.md#clear-and-simple-design One effect on one file; which file goes stays with the collector.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A substitute throws the refusal instead of reporting a removal that did not happen.
   * @evidence contracts/common.md#meaningful-documentation The comment states the effect, the refusal and the default.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only and holds no resource.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only; the collector selects what is removed.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidence contracts/portability.md#os-neutral-implementation The file is a native path, and a refusal by any system arrives as a thrown error.
   */
  remove?: (file: string) => void;

  /**
   * Starts what keeps the maintenance record fresh, or returns `undefined`
   * where nothing can; `startGoBuildCacheHeartbeat` by default.
   *
   * @evidence contracts/common.md#principled-implementation Without a fresh record a build would take the pass for abandoned, so whether the refresher started decides whether anything is removed.
   * @evidence contracts/common.md#clear-and-simple-design One start with one release; the collector keeps the decision.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A substitute that starts nothing returns `undefined`, and the pass then yields.
   * @evidence contracts/common.md#meaningful-documentation The comment states the effect, the refusal and the default.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only; the record releases what was started.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The member passes a native path through unchanged; the default owns the thread and process interfaces.
   */
  startHeartbeat?: (file: string) => { stop: () => void } | undefined;
}
