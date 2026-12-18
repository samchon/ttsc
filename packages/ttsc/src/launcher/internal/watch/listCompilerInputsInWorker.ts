import path from "node:path";
import { Worker } from "node:worker_threads";

import { restoreCompilerError } from "../../../internal/restoreCompilerError";
import { workerModuleUrl } from "../../../internal/workerModuleUrl";
import type { listCompilerInputs } from "./listCompilerInputs";

/**
 * Run one compiler listing on a thread of its own, so the thread that hears the
 * watchers keeps hearing them and keeps admitting publications (#2145).
 *
 * The caller awaits the listing, and the thread ends with it. A listing the
 * compiler failed rejects with the compiler's message, as the synchronous call
 * throws it.
 *
 * @evidence contracts/common.md#principled-implementation The same listing runs elsewhere; its result or its error returns once, and a thread that ends without either rejects.
 * @evidence contracts/common.md#clear-and-simple-design The synchronous listing keeps the only compiler invocation; this function owns the thread.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No partial or earlier membership replaces a failed listing.
 * @evidence contracts/common.md#meaningful-documentation The prose names which thread is freed and when the owned one ends.
 * @evidence contracts/portability.md#os-neutral-implementation Node worker threads and structured clones carry the request on every host.
 * @evidence contracts/performance.md#efficient-algorithms One thread and one compiler process per call, plus a clone of the listed paths.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers decide when an earlier listing still stands.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The worker holds one listing and exits after posting it.
 */
export function listCompilerInputsInWorker(
  ...[project, options]: Parameters<typeof listCompilerInputs>
): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      workerModuleUrl(
        path.join(__dirname, "watchListingWorker" + path.extname(__filename)),
      ),
      {
        workerData: [
          project,
          {
            binary: options.binary,
            compilerArgsCwd: options.compilerArgsCwd,
            env: options.env,
            passthrough: options.passthrough,
            pinCompilerProject: options.pinCompilerProject,
          },
        ] satisfies Parameters<typeof listCompilerInputs>,
      },
    );
    worker.once(
      "message",
      (reply: { inputs: string[] } | { error: unknown }) =>
        "inputs" in reply
          ? resolve(reply.inputs)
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
