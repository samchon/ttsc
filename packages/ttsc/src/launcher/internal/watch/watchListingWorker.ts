/** Answer one compiler listing for `listCompilerInputsInWorker` and exit. */
import { parentPort, workerData } from "node:worker_threads";

import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import { listCompilerInputs } from "./listCompilerInputs";

try {
  parentPort!.postMessage({
    inputs: listCompilerInputs(
      ...(workerData as Parameters<typeof listCompilerInputs>),
    ),
  });
} catch (error) {
  parentPort!.postMessage({ error: serializeCompilerError(error) });
}
