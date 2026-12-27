import type { ITtscCompilerTransformation } from "ttsc";

import { TtscPassVerdictError } from "../errors/TtscPassVerdictError";
import type { TtscTerminalGenerationError } from "../errors/TtscTerminalGenerationError";
import { TERMINAL_TRANSFORM_GENERATIONS } from "./TERMINAL_TRANSFORM_GENERATIONS";
import type { TtscCachedProjectTransform } from "./TtscCachedProjectTransform";
import type { TtscTransformCache } from "./TtscTransformCache";

/**
 * Retain the verdict of a compile this pass already attempted, or return
 * `undefined` when nothing may be retained.
 *
 * Only inside a delivery pass. A pass is the window in which every delivery is
 * settled against the state the pass started from, so an attempt it already
 * made is part of that state and the remaining modules replay it rather than
 * each repeating a whole-project transform to reach the same answer. Outside a
 * pass there is no such window: a compiler failure stays cached and each
 * delivery proves its recorded snapshot like a success's, while a host
 * exception is evicted so a transient host failure never becomes permanent. The
 * verdict records which of the two it replays, so the pass that follows knows
 * whether a recorded snapshot remains to re-prove. Even within that pass,
 * replay checks the compiler failure's declared reads and any digest captured
 * for undeclared reads.
 *
 * @evidence contracts/common.md#principled-implementation Retention requires a failed envelope, a declared epoch, and the same current promise; success with one missing output cannot become a generation-wide verdict.
 * @evidence contracts/common.md#clear-and-simple-design One WeakMap stores the existing or newly wrapped verdict for that promise, keeping pass identity in the error instead of adding another cache-entry format.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The original failure remains observable and its retention cannot escape the declared pass or conceal a successful envelope's per-module absence.
 * @evidence contracts/common.md#meaningful-documentation The comment explains the pass's reuse rationale, why persistent workers outside a pass must retry transient exceptions, and why the verdict records the envelope kind.
 * @evidence contracts/performance.md#efficient-algorithms Current-promise and epoch guards precede one weak lookup; only a new verdict formats a non-Error cause, with text-length scanning and any caller-defined String conversion. Remaining deliveries reuse the verdict without repeating that formatting or whole-project work.
 * @evidence contracts/performance.md#reuse-equivalent-work Remaining modules reuse the same observed failed attempt only in its pass; a successful envelope's missing output is never promoted to a reusable generation failure.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One verdict is weakly keyed by its generation promise, and the stored epoch limits replay authority to the owning pass.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Performs no filesystem, path or process operation of its own.
 */
export function retainPassVerdict(
  cache: TtscTransformCache | undefined,
  key: string,
  generation: Promise<TtscCachedProjectTransform>,
  epoch: number | undefined,
  result: ITtscCompilerTransformation,
  error: unknown,
  wholeEnvironment?: string,
): TtscTerminalGenerationError | undefined {
  // Only an envelope that failed outright is a statement about the generation.
  // `selectTransformedSource` also throws for a file the compile simply has no
  // output for, which is an ordinary condition for a module the bundle reaches
  // but the tsconfig program does not contain, and which says nothing about the
  // other modules. Retaining that would fail the whole pass, naming a file none
  // of them asked about.
  if (
    result.type === "success" ||
    epoch === undefined ||
    cache?.get(key) !== generation
  ) {
    return undefined;
  }
  const existing = TERMINAL_TRANSFORM_GENERATIONS.get(generation);
  if (existing !== undefined) {
    return existing;
  }
  const verdict = new TtscPassVerdictError(
    error,
    epoch,
    result,
    wholeEnvironment,
  );
  TERMINAL_TRANSFORM_GENERATIONS.set(generation, verdict);
  return verdict;
}
