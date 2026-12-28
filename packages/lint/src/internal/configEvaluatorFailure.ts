import fs from "node:fs";

interface ConfigEvaluatorProcessResult {
  error?: Error;
  signal: NodeJS.Signals | null;
  status: number | null;
}

/**
 * Classify the ways the isolated lint-config evaluator can stop.
 *
 * The evaluator writes the child's own output straight to this process's
 * stderr, so a diagnostic has already reached the user by the time anything
 * here runs. What is left to say is only how the process ended: it never
 * launched, something outside killed it, or it exited non-zero after printing
 * its own reason.
 *
 * The caller owns execution time and output routing. This classifier does not
 * infer a timeout or output limit from a failed status, and stores no child
 * output. A result with no error or signal and a null status remains a failure
 * because it does not establish a successful exit.
 *
 * @evidence contracts/common.md#principled-implementation Spawn error, terminating signal and nonzero status are inspected in that order so the returned error describes the actual process outcome.
 * @evidence contracts/common.md#clear-and-simple-design One classifier centralizes process termination reasons without owning execution or output capture.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The classification uses reported process state rather than arbitrary output or runtime thresholds.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains inherited diagnostics and the absence of artificial output limits; paragraphs and the tag boundary follow documentation guidance.
 */
export function configEvaluatorProcessFailure(
  result: ConfigEvaluatorProcessResult,
  configPath: string,
): Error | undefined {
  if (result.error) {
    return new Error(
      `@ttsc/lint: failed to spawn ttsx for ${configPath}: ${result.error.message}`,
    );
  }
  if (result.signal) {
    return new Error(
      `@ttsc/lint: ttsx evaluation of ${configPath} was killed by signal ${result.signal}.`,
    );
  }
  if (result.status !== 0) {
    return new Error(
      `@ttsc/lint: lint config ${configPath} evaluation failed with exit code ${String(result.status)}`,
    );
  }
  return undefined;
}

/**
 * Read the failure envelope the evaluator writes to its result file when it
 * stops on an error it can name.
 *
 * This is the other half of classifying how the evaluation ended, which is why
 * it lives beside {@link configEvaluatorProcessFailure} rather than at the call
 * site: the status says that it failed, and this says why.
 *
 * Only a well-formed envelope is honoured. A real evaluation payload never
 * carries this key. An absent file, a build that failed before the loader ran,
 * a half-written result or an ordinary payload followed by a nonzero exit
 * leaves the process status to speak for itself.
 *
 * The record of what was read until the failure comes along as it stands, from
 * a payload too, for a watch that waits for the repair. Its reader validates
 * it, and does without one that is missing or malformed.
 *
 * @evidence contracts/common.md#principled-implementation JSON parsing plus object and string guards accept only a textual loader-error envelope; absent or malformed data yields no additional reason.
 * @evidence contracts/common.md#clear-and-simple-design A single reader owns failure-envelope decoding beside the process classifier.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing or malformed envelopes do not fabricate success or replace the process failure classification, and the record is typed unknown until its owner has validated it.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes process status from loader reason and documents malformed-envelope handling; paragraphs and tags follow documentation guidance.
 */
export function readConfigEvaluatorFailure(outputPath: string): {
  dependencies: unknown;
  reason: string;
} {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) {
      const { __ttscLoaderError: message, dependencies } = parsed as {
        __ttscLoaderError?: unknown;
        dependencies?: unknown;
      };
      return {
        dependencies,
        reason: typeof message === "string" ? message.trim() : "",
      };
    }
  } catch {
    // The process status is all there is to report.
  }
  return { dependencies: undefined, reason: "" };
}

/**
 * Give an error of the descriptor factory the files whose repair can end it,
 * beside those it has, and return it to be thrown.
 *
 * Ttsc adds them to the files of a watch, under the name a descriptor uses
 * (samchon/ttsc#3903). Each step of the factory that fails adds what it knows.
 * The files are watched by their paths and prove nothing. A folder whose whole
 * listing counts has no such path and is not named.
 *
 * @evidence contracts/common.md#principled-implementation The thrown error keeps its identity, message and stack, and gains one member that ttsc reads.
 * @evidence contracts/common.md#clear-and-simple-design One function merges what the nested steps of the factory know, and none passes it on by hand.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The member is added to an error of the factory's own run, and a thrown value that is no error passes unchanged.
 * @evidence contracts/common.md#meaningful-documentation The comment states who reads the files, what they prove and which input cannot be named.
 */
export function withHostInputs(
  error: unknown,
  inputs: readonly string[],
): unknown {
  if (!(error instanceof Error)) return error;
  const known = (error as { hostInputs?: string[] }).hostInputs ?? [];
  return Object.assign(error, {
    hostInputs: [...new Set([...known, ...inputs])],
  });
}
