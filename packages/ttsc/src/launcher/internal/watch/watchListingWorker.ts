/** Answer one compiler question for `runOnListingThread` and exit. */
import { parentPort, workerData } from "node:worker_threads";

import { answerListingQuestion } from "./answerListingQuestion";

answerListingQuestion(
  workerData as Parameters<typeof answerListingQuestion>[0],
  (reply) => parentPort!.postMessage(reply),
);
