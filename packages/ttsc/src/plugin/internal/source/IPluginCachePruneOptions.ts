import type { PluginBuildLockLease } from "./PluginBuildLockLease";

/**
 * Internal controls for plugin-binary cache maintenance; the single-file
 * collector uses the same numeric controls without `protectedEntries`.
 *
 * Sizes are bytes and ages are milliseconds. Omitted controls use the shared
 * retention policy. Explicit protected entries are caller-selected cache
 * directories; the cold-build caller supplies its just-returned entry, but the
 * collector validates location rather than proving how an entry was produced.
 * This type imposes no finite-number, range or ordering validation.
 *
 * @evidence contracts/common.md#principled-implementation Independent trigger, target, clock and protection fields represent the eviction decisions without confusing byte limits with millisecond age thresholds.
 * @evidence contracts/common.md#clear-and-simple-design One internal option object configures the existing collector instead of a separate deterministic maintenance implementation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Overrides are explicit maintenance inputs shared with production; no branch changes behavior by recognizing a test or expected eviction result.
 * @evidence contracts/common.md#meaningful-documentation Owning prose supplies units, omission behavior and numeric-validation limits; members distinguish forced passes, recent-cohort selection and caller-selected protected entries.
 * @evidence contracts/portability.md#os-neutral-implementation Protected entries are native cache directories validated against the canonical root; numeric byte and millisecond controls do not encode an OS's case or path rules.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface IPluginCachePruneOptions {
  /**
   * Takes the key of a coordination root that is about to be removed; `acquire`
   * is what the collector does itself. A caller that wraps it decides what
   * other processes do right before and right after.
   *
   * @evidence contracts/common.md#principled-implementation The removal is decided by what happened between its own look and its lease, so that step is the one a caller can stand in.
   * @evidence contracts/common.md#clear-and-simple-design The member wraps the one acquisition and leaves both checks after it to the collector.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The wrapper receives the real acquisition; a refused lease stays null.
   * @evidence contracts/common.md#meaningful-documentation The comment states what is wrapped and what a wrapper is for.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only; the collector releases the lease.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only; the acquisition owns its strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The member passes a native lock path through unchanged; the acquisition owns the filesystem interfaces.
   */
  acquireRoot?: (
    lockDir: string,
    acquire: (lockDir: string) => PluginBuildLockLease | null,
  ) => PluginBuildLockLease | null;

  /**
   * The entry the caller just published, which this invocation protects. Its
   * bytes join those the last pass left, and a recent pass is repeated only
   * when the sum is over `maxBytes` or unknown.
   */
  added?: string;

  /** Ignore the once-daily marker. */
  force?: boolean;

  /** Size that triggers LRU pruning. */
  maxBytes?: number;

  /** Current wall-clock time in milliseconds since the Unix epoch. */
  now?: number;

  /**
   * Told each time the collector resolves its root or takes a snapshot of its
   * entries, for a caller that measures its work.
   *
   * @evidence contracts/common.md#principled-implementation The two named steps are the work a pass that is not due must avoid, so their count is the measure.
   * @evidence contracts/common.md#clear-and-simple-design One callback names the step and carries nothing else.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The callback reports work and cannot change what the collector does.
   * @evidence contracts/common.md#meaningful-documentation The comment states when it is called and for whom.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only and holds no resource.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only; the collector owns the strategy it reports.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The two step names carry no operating system interface.
   */
  onWork?: (work: "resolve" | "snapshot") => void;

  /**
   * Told right before each step that removes the coordination root of
   * `lockDir`, once its key is taken: `move` sets the root aside, `release`
   * ends the signs of its holder and `delete` removes what was set aside. A
   * caller can act there as another process would.
   *
   * @evidence contracts/common.md#principled-implementation Another process can act between any two steps, so each of them is announced before it changes a file.
   * @evidence contracts/common.md#clear-and-simple-design One callback names the root and the step and carries nothing else.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The callback announces steps the collector takes in every pass and selects none of them.
   * @evidence contracts/common.md#meaningful-documentation The comment states when it is called and what each step does.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only and holds no resource.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only; the collector owns the steps it announces.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The member passes a native lock path through unchanged; the collector decides the order each system needs.
   */
  onRemoval?: (lockDir: string, step: "move" | "release" | "delete") => void;

  /** Recent-use age for the binary cohort or single-file size protection. */
  protectedAgeMs?: number;

  /** Cache directories explicitly protected by this invocation's caller. */
  protectedEntries?: readonly string[];

  /** Size to prune toward once the ceiling is crossed. */
  targetBytes?: number;
}
