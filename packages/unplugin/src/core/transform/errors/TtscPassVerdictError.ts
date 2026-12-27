import type { ITtscCompilerTransformation } from "ttsc";

import { formatUnknownError } from "../diagnostics/formatUnknownError";
import { generationEnvironmentMatches } from "../validation/generationEnvironmentMatches";
import { TtscTerminalGenerationError } from "./TtscTerminalGenerationError";

/**
 * A compile this pass already attempted, whose envelope failed outright.
 *
 * A broken save can cost a whole-project compile per delivered module
 * (samchon/ttsc#1303). Modules in one pass can replay the same diagnostics
 * while the plugin inputs still match (samchon/ttsc#3568). This also applies to
 * hosts that open one pass for their whole session, such as Bun's runtime
 * plugin and Vite with `server.watch: null` (samchon/ttsc#970).
 *
 * A new pass ends the verdict. A compiler failure keeps its recorded inputs for
 * ordinary admission. A host exception has no inputs to check and the adapter
 * attempts the compile again. A host without passes never retains a verdict and
 * makes the same distinction on each delivery.
 *
 * @evidence contracts/common.md#principled-implementation The epoch records the pass that authorizes replay and the envelope discriminator records whether a recorded snapshot exists to re-prove, while Error cause and the original stack preserve the actual failure; outside that pass callers must prove the generation again or attempt again.
 * @evidence contracts/common.md#clear-and-simple-design A predicate keeps the recorded plugin reads out of serialized errors and shares environment comparison with successful generations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Retry scope comes from the host's explicit epoch, not guessed message severity or synthetic output hiding an adapter failure.
 * @evidence contracts/common.md#meaningful-documentation The comments distinguish pass, session and environment boundaries and explain why a compiler failure can survive the verdict.
 * @evidence contracts/portability.md#os-neutral-implementation The shared comparator applies compiler environment naming rules.
 * @evidence contracts/performance.md#efficient-algorithms
 *   An Error contributes its message and stack directly. Another thrown value
 *   delegates one text conversion and CSI scan to formatUnknownError; that
 *   work follows the produced text length and any user-defined conversion.
 *   Replay checks recorded variables and hashes only for undeclared reads.
 * @evidence contracts/performance.md#reuse-equivalent-work The same pass can reuse the original failure under matching plugin inputs.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The predicate retains only the declared input map, undeclared flag and digest alongside the original error until the verdict is released.
 */
export class TtscPassVerdictError extends TtscTerminalGenerationError {
  /** The delivery pass this verdict belongs to. */
  public readonly epoch: number;

  /**
   * Check recorded plugin reads against this delivery after matching the pass.
   *
   * @evidence contracts/common.md#principled-implementation A compiler failure requires matching recorded variables and a matching digest for undeclared reads. Exceptions have no recorded environment.
   * @evidence contracts/common.md#clear-and-simple-design The predicate delegates to generationEnvironmentMatches, shared with successful generations.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing digest cannot certify an undeclared read.
   * @evidence contracts/common.md#meaningful-documentation The caller supplies the delivery environment and owns the epoch check.
   * @evidence contracts/portability.md#os-neutral-implementation The shared compiler comparison folds variable names on Windows only.
   * @evidence contracts/performance.md#efficient-algorithms Compare declared reads first. Undeclared reads additionally sort and hash eligible variables. Each comparison indexes Windows names when needed.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuse the failure's input records and original digest within the pass. The delivery environment can change between calls.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The closure retains the recorded reads and digest for the verdict's lifetime. It releases each delivery environment after comparing it.
   */
  public readonly matchesEnvironment: (current: NodeJS.ProcessEnv) => boolean;

  /**
   * The failed envelope's discriminator. A `"failure"` generation keeps its
   * recorded snapshot past the pass; an `"exception"` has none.
   */
  public readonly resultType: "failure" | "exception";

  public constructor(
    original: unknown,
    epoch: number,
    result:
      | ITtscCompilerTransformation.IFailure
      | ITtscCompilerTransformation.IException,
    wholeEnvironment?: string,
  ) {
    super(
      original instanceof Error
        ? original.message
        : formatUnknownError(original),
      { cause: original },
    );
    if (original instanceof Error) {
      this.name = original.name;
      if (original.stack !== undefined) this.stack = original.stack;
    } else {
      this.name = "TtscPassVerdictError";
    }
    this.epoch = epoch;
    this.resultType = result.type;
    if (result.type === "exception") {
      this.matchesEnvironment = () => true;
    } else {
      const { environmentInputs, environmentReadsUndeclared } = result;
      const reads = { environmentInputs, environmentReadsUndeclared } as const;
      this.matchesEnvironment = (current) =>
        generationEnvironmentMatches(reads, wholeEnvironment, current);
    }
  }
}
