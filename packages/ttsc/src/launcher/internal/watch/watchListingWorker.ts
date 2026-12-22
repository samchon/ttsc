/** Answer one compiler question for `runOnListingThread` and exit. */
import { parentPort, workerData } from "node:worker_threads";

import { serializeCompilerError } from "../../../internal/serializeCompilerError";
import { listCompilerInputs } from "./listCompilerInputs";
import { locateUnresolvedImports } from "./locateUnresolvedImports";

const { question, request } = workerData as {
  question: "inputs" | "unresolved";
  request: Parameters<typeof listCompilerInputs>;
};
try {
  parentPort!.postMessage({
    answer:
      question === "inputs"
        ? listCompilerInputs(...request)
        : locateUnresolvedImports(...request),
  });
} catch (error) {
  parentPort!.postMessage({ error: serializeCompilerError(error) });
}
