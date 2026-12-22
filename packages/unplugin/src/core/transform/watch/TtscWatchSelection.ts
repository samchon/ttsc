import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import type { TtscWatchInput } from "./TtscWatchInput";

/**
 * What a delivery's watch notifications need from the project selection that
 * routed its file: reported config reads and failed discovery candidates,
 * handed to the host beside every notification's own inputs
 * (`selectionInputs`), the filesystem their evidence is read through, and the
 * selected tsconfig, which spells the project for a notification that has no
 * generation to spell it.
 *
 * @evidence contracts/common.md#principled-implementation The consulted configs preserve routing dependencies independently of the selected project, and the filesystem records which native view supplies their facts.
 * @evidence contracts/common.md#clear-and-simple-design A readonly delivery context groups routing inputs and their observation capability without copying project-generation state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The full consulted sequence is represented instead of assuming the selected tsconfig alone explains project routing.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains each field's notification role; spaced member comments and separated tags follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation The supplied filesystem owns native observation and the selected config retains adapter spelling, avoiding an implicit global filesystem or case-policy premise.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscWatchSelection only declares a shape; it has no computation at
 *   runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscWatchSelection only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscWatchSelection only declares a shape; it has no handle or retained
 *   state at runtime.
 */
export interface TtscWatchSelection {
  /**
   * Ordered reported routing spellings, including failed discovery predicates;
   * a listed candidate need not have had readable config contents.
   */
  readonly consulted: readonly string[];

  /** The filesystem the delivery reads through. */
  readonly filesystem: TtscTransformFilesystemOperations;

  /**
   * The state of the consulted configs and the selected one, taken when they
   * routed the file; absent when the selection kept none
   * (`routedWatchInputs`).
   */
  readonly inputs?: readonly TtscWatchInput[];

  /** The selected project's tsconfig, as the adapter names it. */
  readonly tsconfig: string;
}
