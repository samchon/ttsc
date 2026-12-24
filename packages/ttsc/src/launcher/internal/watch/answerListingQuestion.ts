import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import { ListingQuestion } from "./ListingQuestion";

/**
 * Answer one question on the thread that owns it, exactly once.
 *
 * An answer that cannot cross to the asking thread is reported as the failure
 * it is, like one the compiler refused.
 *
 * @param operations Answers in place of the compiler.
 * @evidence contracts/common.md#principled-implementation The named operation runs once, and its result or its error is posted once.
 * @evidence contracts/common.md#clear-and-simple-design The worker entry only connects this function to its thread's channel.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No failure is answered with an empty or earlier result.
 * @evidence contracts/common.md#meaningful-documentation The prose states what happens to an answer that cannot be posted.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The operations own every path and process.
 * @evidence contracts/performance.md#efficient-algorithms One operation and one message.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A thread answers one question.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained after the message.
 */
export function answerListingQuestion(
  asked: { question: ListingQuestion.Name; request: ListingQuestion.Request },
  post: (reply: { answer: unknown } | { error: unknown }) => void,
  operations: typeof ListingQuestion.operations = ListingQuestion.operations,
): void {
  try {
    post({ answer: operations[asked.question](...asked.request) });
  } catch (error) {
    post({ error: serializeCompilerError(error) });
  }
}
