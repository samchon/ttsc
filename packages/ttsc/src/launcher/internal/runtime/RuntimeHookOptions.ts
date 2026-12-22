import type { RuntimeEntryPreparer } from "./RuntimeEntryPreparer";

/**
 * Options of {@link installRuntimeHooks}.
 *
 * Direct `ttsx` installs the hooks without options: its one entry project was
 * prepared by the parent before the child started, and that parent starts the
 * run's background builds. `ttsc/register` passes both callbacks, because a
 * host such as Mocha discovers TypeScript roots only after the hooks are live
 * and has no parent to ask.
 *
 * @evidence contracts/common.md#principled-implementation Optional callbacks distinguish a prebuilt direct entry from a host that discovers roots after registration; absence preserves the direct launcher's existing manifest and worker ownership.
 * @evidence contracts/common.md#clear-and-simple-design Each optional callback delegates one decision to its owner instead of mixing compiler options or build state into hook configuration.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Host preparation is an explicit injection boundary; this options type introduces no foreign mutation or consumer-specific branch.
 * @evidence contracts/common.md#meaningful-documentation The native paragraphs explain why the callbacks are optional and how direct ttsx differs from a discovering host.
 * @evidence contracts/portability.md#os-neutral-implementation The callbacks take resolved native filenames, keeping filesystem representation explicit at the boundary.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface RuntimeHookOptions {
  /** Prepare and type-check a TypeScript root discovered after registration. */
  prepareEntry?: RuntimeEntryPreparer;

  /**
   * Told that this process is about to compile a dependency's project.
   *
   * @evidence contracts/common.md#principled-implementation The report comes before the compile, so its owner can start the dependents while this process works.
   * @evidence contracts/common.md#clear-and-simple-design The project's configuration path is all a report carries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An absent callback leaves the parent's request path as the only report.
   * @evidence contracts/common.md#meaningful-documentation States when the callback runs and for which project.
   * @evidence contracts/portability.md#os-neutral-implementation It takes the resolved native path of the configuration.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Member signature chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Member signature coordinates no shared work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Member signature holds no resource.
   */
  onDependencyCompile?: (tsconfig: string) => void;
}
