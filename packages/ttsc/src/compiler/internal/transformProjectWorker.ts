/**
 * Entry of the worker threads {@link transformProjectInWorker} runs project
 * transforms on.
 */
import { parentPort } from "node:worker_threads";

import type { TransformProjectWorkerRequest } from "./TransformProjectWorkerRequest";
import { handleTransformProjectWorkerRequest } from "./handleTransformProjectWorkerRequest";

parentPort?.on("message", (request: TransformProjectWorkerRequest) => {
  parentPort!.postMessage(handleTransformProjectWorkerRequest(request));
});
