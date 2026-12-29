import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

/**
 * Run a case that counts calls in a fresh V8 isolate. Earlier cases in a shared
 * unit worker can leave compiled functions without precise counts. The thread
 * inherits the process guard and registers the authored loader. Only a matching
 * receipt after the assertions and a clean exit count. Decide platform skips
 * before starting the thread. A skip inside it fails the case (#3574).
 *
 * The unit coverage must not count in the thread. V8 has one set of counts per
 * isolate and keeps the block counts of a function when a second count starts,
 * so the case would read calls from before its own. Node starts that count by
 * the `NODE_V8_COVERAGE` of the process, not by the variables given to the
 * thread, so the thread ends it before it loads the case. The variable is left
 * out as well, because Node reads that copy to write a report at the exit. What
 * the thread runs is therefore missing from the unit coverage.
 *
 * @param url Module URL of the test that runs directly in the worker.
 * @evidence contracts/common.md#principled-implementation The worker awaits the named test and reports the runner's false skip result separately. An error, skip, missing or mismatched receipt or nonzero exit fails the case.
 * @evidence contracts/common.md#clear-and-simple-design Each test owns its counts. This helper owns the isolate, loader and completion checks.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Worker startup inherits the process guard and uses the unit loader. No assertion is bypassed or retried.
 * @evidence contracts/common.md#meaningful-documentation The comment states the reason for isolation, the caller's thread branch and the conditions for completion.
 * @evidence contracts/portability.md#os-neutral-implementation Native URL conversion and basename select the export. The thread inherits the parent's arguments, working directory and temporary root, checked on exit. The variable and the inspector protocol are the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each case starts one worker and compares one receipt proportional to the argument and path bytes. Module loading and the test dominate the cost.
 * @evidence contracts/performance.md#reuse-equivalent-work Reusing an isolate would carry earlier compilation into the counts. One worker serves all measurements of this case.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The parent retains the last receipt and one error until worker exit. The unit runner owns the deadline if the thread hangs.
 */
export function runCoverageCase(url: string): Promise<void> {
  const name = path.basename(fileURLToPath(url), ".ts");
  const loader = new URL(
    "../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  const { NODE_V8_COVERAGE: _count, ...env } = process.env;
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(
      `import("node:worker_threads").then(async ({ parentPort, workerData }) => {
        const { Session } = await import("node:inspector");
        const session = new Session();
        session.connect();
        session.post("Profiler.enable");
        session.post("Profiler.stopPreciseCoverage");
        session.disconnect();
        const { loader, url, name } = workerData;
        await import(loader);
        const entry = await import(url);
        if ((await entry[name]()) === false)
          return parentPort.postMessage(false);
        parentPort.postMessage({ completed: true, loader, url, name,
          execArgv: process.execArgv, cwd: process.cwd(),
          temporaryRoot: (await import("node:os")).tmpdir() });
      }).catch(error => { console.dir(error, { depth: null }); throw error; });`,
      { env, eval: true, workerData: { loader, url, name } },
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
      if (receipt === false) {
        reject(new Error(`${name} skipped in coverage worker`));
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
