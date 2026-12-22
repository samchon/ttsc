import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { SourceNativeRetirement } from "../../../../../packages/ttsc/src/internal/SourceNativeRetirement";
import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a waiter does not adopt a published binary while a native process of
 * the build that published it may still run.
 *
 * 1. Hold the build lock with one native process begun and not settled, and publish
 *    the binary.
 * 2. Let a waiter on another thread register its fence, and require that it has not
 *    returned.
 * 3. Settle the process as joined and release the lock: the waiter returns, takes
 *    the lock and reads the published bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production synchronous waiter runs in a worker against a lock the test holds; its observer record and a shared cell show that it waits, its answer that it adopted the binary.
 * @evidence contracts/testing.md#independent-expectations The authored order of publication, settlement and release fixes when the waiter may return, and the binary holds literal bytes.
 * @evidence contracts/testing.md#distinguishing-cases The same published binary is refused while its producer is unsettled and adopted after it.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary cache, one lock and one worker, joins the worker on every path and starts no process.
 */
export async function test_sourcenativeretirement_pending_waiter_reuses_binary_after_actual_join(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-pending-waiter-"),
  );
  const cache = path.join(root, "cache");
  fs.mkdirSync(cache);
  const binaryPath = path.join(cache, "plugin");
  const lockDir = `${cache}.lock`;
  const scope = SourceNativeRetirement.createScope("producer");
  const lease = SourceNativeRetirement.run(scope, () =>
    acquirePluginBuildLock(lockDir),
  );
  assert.ok(lease);
  SourceNativeRetirement.run(scope, () =>
    SourceNativeRetirement.begin("normal-reader"),
  );
  const failures: unknown[] = [];
  const record = (error: unknown): void => {
    if (!failures.includes(error)) failures.push(error);
  };
  let worker: Worker | undefined;
  let workerExit: Promise<number> | undefined;
  let workerJoined = false;
  let released = false;
  let releaseCompleted = false;
  const release = (): void => {
    if (released) return;
    SourceNativeRetirement.run(scope, () => {
      SourceNativeRetirement.settle("normal-reader", "joined");
      released = true;
      releasePluginBuildLock(lockDir, lease);
      releaseCompleted = true;
    });
  };
  const returned = new SharedArrayBuffer(4);
  const protocol = PluginBuildLockProtocol.pluginBuildLockProtocolDir(lockDir);
  try {
    fs.writeFileSync(binaryPath, "published binary");
    worker = new Worker(
      `const {parentPort,workerData:d}=require('node:worker_threads');
      (async()=>{await import(d.loader);const {waitForPluginBinary:wait}=await import(d.waiter);const {acquirePluginBuildLock:acquire}=await import(d.acquire);const {releasePluginBuildLock:release}=await import(d.release);const {waitFor:observe}=await import(d.condition);const fs=require('node:fs');
      const result=wait(d.opts);Atomics.store(new Int32Array(d.returned),0,1);let lease;await observe(()=>Boolean(lease=acquire(d.opts.lockDir)),'actual waiter key release');try{parentPort.postMessage({result,bytes:fs.readFileSync(d.opts.binaryPath,'utf8')});}finally{release(d.opts.lockDir,lease);}
      })().catch(error=>{throw error});`,
      {
        eval: true,
        workerData: {
          returned,
          condition: pathToFileURL(
            path.resolve(
              import.meta.dirname,
              "../../../../utils/src/internal/waitFor.ts",
            ),
          ).href,
          opts: {
            binaryPath,
            lockDir,
            lockInfo: {
              label: "plugin",
              pluginName: "normal-fanout",
              quiet: true,
            },
            // This is successful-publication coverage, not the separate timeout-refusal case.
            // The original Worker error/exit and parent release own completion.
            timeoutMs: Number.POSITIVE_INFINITY,
          },
          loader: pathToFileURL(
            path.resolve(
              import.meta.dirname,
              "../../../../../config/register-unit-loader.mjs",
            ),
          ).href,
          waiter: pathToFileURL(
            path.resolve(
              import.meta.dirname,
              "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary.ts",
            ),
          ).href,
          acquire: pathToFileURL(
            path.resolve(
              import.meta.dirname,
              "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock.ts",
            ),
          ).href,
          release: pathToFileURL(
            path.resolve(
              import.meta.dirname,
              "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock.ts",
            ),
          ).href,
        },
      },
    );
    let workerEnded = false;
    let workerFailure: { error: unknown } | undefined;
    workerExit = new Promise<number>((resolve) => {
      worker!.once("exit", (code) => {
        workerEnded = true;
        workerJoined = true;
        resolve(code);
      });
    });
    const answer = new Promise<unknown>((resolve, reject) => {
      worker!.once("message", resolve);
      worker!.once("error", reject);
      worker!.once("exit", () =>
        reject(new Error("waiter exited before its answer")),
      );
    });
    worker.once("error", (error) => {
      workerFailure = { error };
      record(error);
    });
    void answer.catch(() => undefined);
    await waitFor(
      () => {
        const observers = path.join(
          protocol,
          "current",
          PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OBSERVERS_DIR,
        );
        return (
          fs.existsSync(observers) && fs.readdirSync(observers).length !== 0
        );
      },
      "actual waiter fence",
      {
        check: () => {
          if (workerFailure !== undefined) throw workerFailure.error;
          assert.equal(
            workerEnded,
            false,
            "waiter closed before fence publication",
          );
        },
      },
    );
    assert.equal(Atomics.load(new Int32Array(returned), 0), 0);
    release();
    assert.deepEqual(await answer, {
      result: { outcome: "published" },
      bytes: "published binary",
    });
    assert.equal(await workerExit, 0);
  } catch (error) {
    record(error);
  } finally {
    if (worker !== undefined && !workerJoined) {
    try {
        await worker.terminate();
      } catch (error) {
        record(error);
      }
      await workerExit;
    }
    try {
      release();
      } catch (error) {
        record(error);
      }
    if (
      !releaseCompleted ||
      fs.existsSync(path.join(protocol, "current")) ||
      SourceNativeRetirement.isProtected(protocol)
    )
      TestProject.retainTemporaryDirectory(
        root,
        "The pending retirement was not settled",
      );
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "Pending waiter ownership assertions failed",
    );
}
