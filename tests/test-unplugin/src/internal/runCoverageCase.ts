import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

/**
 * Run a case that counts calls in a fresh V8 isolate. Earlier cases in a shared
 * unit worker can leave compiled functions without precise counts. The thread
 * inherits the process guard and registers the authored loader. Only a matching
 * receipt after the assertions and a clean exit count.
 */
export function runCoverageCase(url: string): Promise<void> {
  const name = path.basename(fileURLToPath(url), ".ts");
  const loader = new URL(
    "../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(
      `import("node:worker_threads").then(async ({ parentPort, workerData }) => {
        const { loader, url, name } = workerData;
        await import(loader);
        const entry = await import(url);
        await entry[name]();
        parentPort.postMessage({ completed: true, loader, url, name,
          execArgv: process.execArgv, cwd: process.cwd(),
          temporaryRoot: (await import("node:os")).tmpdir() });
      }).catch(error => { console.dir(error, { depth: null }); throw error; });`,
      { eval: true, workerData: { loader, url, name } },
    );
    let receipt: unknown;
    let failed = false;
    let failure: unknown;
    worker.on("message", (message: unknown) => {
      receipt = message;
    });
    worker.once("error", (error) => {
      failed = true;
      failure = error;
    });
    worker.once("exit", (code) => {
      if (failed || code !== 0) {
        reject(
          new Error(`${name} worker exited ${code}, error event ${failed}`, {
            cause: failure,
          }),
        );
        return;
      }
      try {
        assert.deepEqual(receipt, {
          completed: true,
          loader,
          url,
          name,
          execArgv: process.execArgv,
          cwd: process.cwd(),
          temporaryRoot: os.tmpdir(),
        });
        resolve();
      } catch (cause) {
        reject(
          new Error(`${name} worker exited ${code} with an invalid receipt`, {
            cause,
          }),
        );
      }
    });
  });
}
