import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { runOnListingThread } from "../../../../../packages/ttsc/src/launcher/internal/watch/runOnListingThread";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a question to the listing thread is settled once, by its first
 * outcome, and carries data only.
 *
 * A thread that breaks or ends early says nothing by itself. Without its events a
 * watch would wait forever for the files it has to hear.
 *
 * 1. Answer twice and end: the first answer stands.
 * 2. Answer with an error, break, and end without an answer: each rejects with
 *    what happened.
 * 3. In every case the request holds the options of a listing and nothing else, so
 *    a function among them does not stop the thread from starting.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner of the thread listens to a supplied one, whose events the case emits.
 * @evidence contracts/testing.md#independent-expectations The first event decides by the contract of a promise, and the request is written out in full.
 * @evidence contracts/testing.md#distinguishing-cases An answer, a later answer, an error that was sent, an error of the thread and an end with status 0.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread or process starts.
 */
export async function test_a_listing_thread_settles_its_question_once(): Promise<void> {
  const root = path.resolve("workspace", "app");
  const project = {
    path: path.join(root, "tsconfig.json"),
    root,
  } as Parameters<typeof runOnListingThread>[1][0];
  const [a, b] = [path.join(root, "a.ts"), path.join(root, "b.ts")];
  const settle = async (run: (thread: EventEmitter) => void) => {
    const thread = new EventEmitter();
    const requests: unknown[] = [];
    const answer = runOnListingThread(
      "inputs",
      [
        project,
        { binary: "chosen", env: { OWN: "2" }, cwd: () => {} } as never,
      ],
      (request) => {
        requests.push(structuredClone(request));
        return thread as unknown as Worker;
      },
    );
    run(thread);
    assert.deepEqual(requests, [
      {
        question: "inputs",
        request: [
          project,
          {
            binary: "chosen",
            compilerArgsCwd: undefined,
            env: { OWN: "2" },
            passthrough: undefined,
            pinCompilerProject: undefined,
          },
        ],
      },
    ]);
    return answer;
  };

  const ledger = new TestFailureLedger();
  await ledger.rowAsync("the first answer stands", async () =>
    assert.deepEqual(
      await settle((thread) => {
        thread.emit("message", { answer: [a] });
        thread.emit("message", { answer: [b] });
        thread.emit("exit", 1);
      }),
      [a],
    ),
  );
  for (const [name, run, message] of [
    [
      "an error that was sent",
      (thread: EventEmitter) =>
        thread.emit("message", { error: { message: "no compiler" } }),
      /no compiler/,
    ],
    [
      "a broken thread",
      (thread: EventEmitter) => thread.emit("error", new Error("heap")),
      /heap/,
    ],
    [
      "an end without an answer",
      (thread: EventEmitter) => thread.emit("exit", 0),
      /thread exited with code 0/,
    ],
  ] as const)
    await ledger.rowAsync(name, () => assert.rejects(settle(run), message));
  ledger.throwIfFailed("a question to the listing thread failed");
}
