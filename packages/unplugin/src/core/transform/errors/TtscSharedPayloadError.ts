/**
 * A module text or source map of an adopted publication was missing or altered
 * when its delivery read it (samchon/ttsc#2313).
 *
 * This says nothing about the project or the module. The delivery drops the
 * adopted generation and obtains another one, so the error never reaches the
 * bundler. A distinct type keeps it apart from a compile failure.
 *
 * @evidence contracts/common.md#principled-implementation The type names a storage fault, which is recovered by another generation, apart from a verdict about the program.
 * @evidence contracts/common.md#clear-and-simple-design One error value carries the payload address for a diagnostic.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Callers recognize the class, never the message text.
 * @evidence contracts/common.md#meaningful-documentation The summary states who handles the error and why the bundler never sees it.
 * @evidence contracts/portability.md#os-neutral-implementation The payload path keeps its native spelling.
 * @evidence contracts/performance.md#efficient-algorithms Constant work besides the message.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Computes nothing that could be reused.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains only the message and its cause.
 */
export class TtscSharedPayloadError extends Error {
  public constructor(file: string, cause?: unknown) {
    super(`ttsc: the shared compile payload ${file} is missing or altered`, {
      cause,
    });
    this.name = "TtscSharedPayloadError";
  }
}
