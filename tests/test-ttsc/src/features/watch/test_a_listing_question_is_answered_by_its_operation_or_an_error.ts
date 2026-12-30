import assert from "node:assert/strict";
import path from "node:path";

import { answerListingQuestion } from "../../../../../packages/ttsc/src/launcher/internal/watch/answerListingQuestion";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

type Reply = { answer: unknown } | { error: unknown };

/**
 * Verifies the listing thread answers each question with its own operation, and
 * sends an error for whatever stops the answer.
 *
 * The side that asked hears only what is sent. An answer that cannot be cloned
 * would otherwise end the thread without a word of the cause.
 *
 * 1. Ask both questions: each reply holds what its operation returned.
 * 2. Refuse to send an answer, and let an operation throw: an error is sent, with
 *    the message of the cause.
 *
 * @evidence contracts/testing.md#behavioral-verification The production side that answers runs over supplied operations and a supplied way back.
 * @evidence contracts/testing.md#independent-expectations Each operation returns its own literal, and each failure carries its own message.
 * @evidence contracts/testing.md#distinguishing-cases Two questions with different answers; a failure while answering against one while sending.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread or process starts.
 */
export function test_a_listing_question_is_answered_by_its_operation_or_an_error(): void {
  const root = path.resolve("workspace", "app");
  type Asked = Parameters<typeof answerListingQuestion>[0];
  const project = {
    path: path.join(root, "tsconfig.json"),
    root,
  } as Asked["request"][0];
  const [a, b] = [path.join(root, "a.ts"), path.join(root, "b.ts")];
  const operations = {
    inputs: () => [a],
    unresolved: () => ({ files: [b], places: [] }),
  };
  const ledger = new TestFailureLedger();
  for (const [question, answer] of [
    ["inputs", [a]],
    ["unresolved", { files: [b], places: [] }],
  ] as const)
    ledger.row(question, () => {
      const replies: Reply[] = [];
      answerListingQuestion(
        { question, request: [project, {}] },
        (reply) => replies.push(reply),
        operations,
      );
      assert.deepEqual(replies, [{ answer }]);
    });
  for (const [message, supplied] of [
    ["could not be cloned", operations],
    [
      "no compiler",
      {
        ...operations,
        inputs: (): string[] => {
          throw new Error("no compiler");
        },
      },
    ],
  ] as const)
    ledger.row(message, () => {
      const messages: unknown[] = [];
      answerListingQuestion(
        { question: "inputs", request: [project, {}] },
        (reply: Reply) => {
          if ("answer" in reply) throw new Error("could not be cloned");
          messages.push((reply.error as { message: string }).message);
        },
        supplied,
      );
      assert.deepEqual(messages, [message]);
    });
  ledger.throwIfFailed("a question was not answered");
}
