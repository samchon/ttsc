import type { ICompilerService } from "../../structures/ICompilerService";

/**
 * Why a bundle result has no JavaScript to execute, or null when it can run.
 *
 * Findings alone do not stop execution: a type error still comes with emitted
 * JavaScript, as `tsc` does without `noEmitOnError`. A failure without any
 * JavaScript, such as a type that typia rejects, has nothing to run, so its
 * errors are the answer.
 *
 * @evidence contracts/common.md#principled-implementation The result variant and the presence of emitted text decide whether there is a program; error findings explain its absence and warnings are left out because they never cause it.
 * @evidence contracts/common.md#clear-and-simple-design One pure function keeps the decision testable outside React and gives the notice and the console the same text.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The reported text is the compiler's own; a payload without a message gets a fixed sentence rather than an empty run.
 * @evidence contracts/common.md#meaningful-documentation Native prose states which failures still execute and why.
 */
export function describeBundleFailure(
  result: ICompilerService.IResult,
): string | null {
  if (result.type === "error")
    return typeof result.value === "string"
      ? result.value
      : ((result.value as { message?: string } | null)?.message ??
          "Bundle failed");
  if (result.type === "success" || result.value !== "") return null;
  return result.diagnostics
    .filter((diagnostic) => diagnostic.severity === "error")
    .map(
      ({ line, column, code, message }) =>
        `${line}:${column} - ${code === undefined ? "" : `${code}: `}${message}`,
    )
    .join("\n");
}
