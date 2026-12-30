import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies waiter cancellation preserves its live source-lock holder.
 *
 * The first sleep of the worker establishes that it found the lock held;
 * cancellation must withdraw only that worker's admission.
 *
 * 1. Contrast pre-aborted, published and released waits.
 * 2. Cancel a waiting worker and join its actual exit.
 * 3. Preserve holder bytes and exclusion until normal release and reacquisition.
 *
 * @evidence contracts/testing.md#behavioral-verification Pre-aborted scopes refuse both published and absent binaries. A worker calls the real synchronous waiter; its first sleep precedes cancellation. The holder's exact owner bytes and lease remain intact, and normal released/published controls still succeed after the scope ends.
 * @evidence contracts/testing.md#independent-expectations An acquired live holder must remain exclusively owned until its own release; cancellation belongs to the waiter. AbortError is the scoped cancellation contract, distinct from a timeout or a published result.
 * @evidence contracts/testing.md#distinguishing-cases Pre-cancel, cancellation during a live wait, published success, released success and reacquisition distinguish admission, wakeup and scope restoration without guessing how long startup takes.
 * @evidence contracts/testing.md#execution-ownership One temporary root and one actual worker run source operations without Go or a compiler. The worker reports its first sleep and then sleeps for real. The parent cancels and joins it before releasing the real holder in finally. Unconfirmed worker closure retains the root instead of claiming cleanup.
 */
export async function test_waitforpluginbinary_cancellation_preserves_the_live_holder(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-cancellable-wait-");
  const entry = path.join(root, "entry");
  const lock = pluginBuildLock(entry);
  const shared = {
    binaryPath: path.join(root, "plugin"),
    lockInfo: { label: "source plugin", pluginName: "waiter", quiet: true },
    timeoutMs: 600_000,
  };
  const opts = { ...shared, lock };
  const aborted = new SharedArrayBuffer(4);
  Atomics.store(new Int32Array(aborted), 0, 1);
  for (const published of [false, true]) {
    if (published) fs.writeFileSync(opts.binaryPath, "published");
    assert.throws(
      () =>
        OwnedSynchronousProcess.run({ cancel: aborted }, () =>
          waitForPluginBinary(opts),
        ),
      { name: "AbortError" },
    );
  }
  assert.deepEqual(waitForPluginBinary(opts), { outcome: "published" });
  fs.rmSync(opts.binaryPath);
  assert.deepEqual(waitForPluginBinary(opts), { outcome: "released" });

  const lease = AuthoredLock.acquire(lock);
  const ownerFile = path.join(lease.directory, "owner.json");
  const owner = fs.readFileSync(ownerFile);
  const cancel = new SharedArrayBuffer(4);
  let worker: Worker | undefined;
  let exited: Promise<number> | undefined;
  let joined = false;
  try {
    const source = (file: string): string =>
      pathToFileURL(
        path.resolve(
          import.meta.dirname,
          "../../../../../packages/ttsc/src",
          file,
        ),
      ).href;
    worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       (async () => {
         await import(workerData.loader);
         const { OwnedSynchronousProcess } = await import(workerData.owner);
         const { pluginBuildLock } = await import(workerData.lock);
         const { waitForPluginBinary } = await import(workerData.waiter);
         let sleeps = 0;
         const time = {
           now: () => performance.now(),
           sleep: (milliseconds) => {
             if (++sleeps === 1) parentPort.postMessage('waiting');
             OwnedSynchronousProcess.sleep(milliseconds);
           },
         };
         const opts = { ...workerData.shared, lock: pluginBuildLock(workerData.entry) };
         try {
           OwnedSynchronousProcess.run({ cancel: workerData.cancel }, () => waitForPluginBinary(opts, time));
           parentPort.postMessage('returned');
         } catch (error) { parentPort.postMessage(error.name); }
       })().catch((error) => { throw error; });`,
      {
        eval: true,
        workerData: {
          cancel,
          entry,
          shared,
          loader: pathToFileURL(
            path.resolve(
              import.meta.dirname,
              "../../../../../config/register-unit-loader.mjs",
            ),
          ).href,
          lock: source("plugin/internal/source/pluginBuildLock.ts"),
          owner: source("internal/OwnedSynchronousProcess.ts"),
          waiter: source("plugin/internal/source/waitForPluginBinary.ts"),
        },
      },
    );
    const messages: unknown[] = [];
    const waiting = new Promise<void>((resolve, reject) => {
      worker!.once("message", () => resolve());
      worker!.once("error", reject);
    });
    worker.on("message", (message) => messages.push(message));
    exited = new Promise<number>((resolve) => worker!.once("exit", resolve));
    await waiting;
    assert.deepEqual(messages, ["waiting"], "the worker ended without a wait");
    Atomics.store(new Int32Array(cancel), 0, 1);
    Atomics.notify(new Int32Array(cancel), 0);
    assert.equal(await exited, 0);
    joined = true;
    assert.deepEqual(messages, ["waiting", "AbortError"]);
    assert.deepEqual(fs.readFileSync(ownerFile), owner);
    assert.equal(lock.acquire(), "held");
  } finally {
    Atomics.store(new Int32Array(cancel), 0, 1);
    Atomics.notify(new Int32Array(cancel), 0);
    if (exited !== undefined) {
      await exited;
      joined = true;
    }
    if (worker !== undefined && !joined)
      TestProject.retainTemporaryDirectory(
        root,
        "Source waiter worker closure was not confirmed",
      );
    assert.equal(lock.release(lease), true);
  }
  assert.equal(lock.release(AuthoredLock.acquire(lock)), true);
}
