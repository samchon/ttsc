import path from "node:path";
import { Worker } from "node:worker_threads";

import { HostProcessStart } from "../../../compiler/internal/HostProcessStart";
import { restoreCompilerError } from "../../../internal/restoreCompilerError";
import { workerModuleUrl } from "../../../internal/workerModuleUrl";
import type { ListingQuestion } from "./ListingQuestion";

/**
 * Run one blocking compiler question on a thread of its own, so the thread that
 * hears the watchers keeps hearing them and keeps admitting publications
 * (#2145).
 *
 * The caller awaits the answer, and the thread ends with it. A question the
 * compiler failed rejects with the compiler's message, as the synchronous call
 * throws it.
 *
 * @param question Which operation the thread runs.
 * @param open Answers in place of the thread.
 * @evidence contracts/common.md#principled-implementation The same operation runs elsewhere; its result or its error returns once, and a thread that ends without either rejects.
 * @evidence contracts/common.md#clear-and-simple-design The synchronous operations keep the compiler invocation; this function owns the thread.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No partial or earlier answer replaces a failed one.
 * @evidence contracts/common.md#meaningful-documentation The prose names which thread is freed and when the owned one ends.
 * @evidence contracts/portability.md#os-neutral-implementation Node worker threads and structured clones carry the request on every host.
 * @evidence contracts/performance.md#efficient-algorithms One thread and one compiler process per call, plus a clone of the answer.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers decide when an earlier answer still stands.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The worker holds one answer and exits after posting it.
 */
export function runOnListingThread<Question extends ListingQuestion.Name>(
  question: Question,
  [project, options, built]: ListingQuestion.Request,
  open: typeof openListingThread = openListingThread,
): Promise<ListingQuestion.Answer<Question>> {
  return new Promise((resolve, reject) => {
    // The caller's own options can hold what no thread can receive.
    const data = {
      binary: options.binary,
      compilerArgsCwd: options.compilerArgsCwd,
      env: options.env,
      passthrough: options.passthrough,
      pinCompilerProject: options.pinCompilerProject,
    };
    const worker = open({
      question,
      request: built === undefined ? [project, data] : [project, data, built],
    });
    worker.once(
      "message",
      (
        reply:
          | { answer: ListingQuestion.Answer<Question> }
          | { error: unknown },
      ) =>
        "answer" in reply
          ? resolve(reply.answer)
          : reject(restoreCompilerError(reply.error)),
    );
    worker.once("error", reject);
    worker.once("exit", (code) =>
      reject(
        new Error(`ttsc: compiler listing thread exited with code ${code}`),
      ),
    );
  });
}

/** Start the thread that answers one question. */
function openListingThread(asked: {
  question: ListingQuestion.Name;
  request: ListingQuestion.Request;
}): Pick<Worker, "once"> {
  return new Worker(
    workerModuleUrl(
      path.join(__dirname, "watchListingWorker" + path.extname(__filename)),
    ),
    { workerData: HostProcessStart.handOn(asked) },
  );
}
