import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Worker, WorkerOptions } from "node:worker_threads";

import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";

/**
 * Verifies that the worker which asks Node how its loader treats a CommonJS
 * module can fail without ending the program.
 *
 * The worker runs every preload of the program again. One that works only in
 * the main thread throws there, and Node ends a process for a worker's error
 * that nobody hears.
 *
 * 1. Let the worker give each answer, and fail after each. Read the answer, the one
 *    end of the worker and that its error was heard.
 * 2. Read that the worker keeps the flags and the environment of the program,
 *    since a loader hook of a preload can change the answer (samchon/ttsc#2724).
 * 3. Refuse the thread. That is no answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The production probe starts an authored worker, which stores its answer where the real one does.
 * @evidence contracts/testing.md#independent-expectations The three stored numbers stand for a kept, a narrowed and a failed import. An emitter throws an error that nobody hears, as a worker's does.
 * @evidence contracts/testing.md#distinguishing-cases An import that failed is told from a narrowed one, and a probe that silences its worker by dropping the flags fails step 2.
 * @evidence contracts/testing.md#execution-ownership No thread starts, and the answer is there before the wait, so nothing waits.
 */
export function test_loader_probe_survives_a_preload_that_fails_in_its_worker(): void {
  for (const [stored, expected] of [
    [1, true],
    [2, false],
    [3, undefined],
  ] as const) {
    const requests: WorkerOptions[] = [];
    let ends = 0;
    const worker = Object.assign(new EventEmitter(), {
      threadId: 7,
      terminate: () => {
        ++ends;
        return Promise.resolve(1);
      },
    });
    const answer = RuntimeLoaderCapabilities.probeHookedCommonJsRequire(
      (_, options) => {
        requests.push(options);
        Atomics.store(options.workerData as Int32Array, 0, stored);
        return worker as unknown as Worker;
      },
    );
    assert.equal(answer, expected);
    assert.equal(ends, 1);
    // Without a listener this throws.
    worker.emit("error", new Error("a preload needs the main thread"));
    const [{ env, execArgv }] = requests as [WorkerOptions];
    assert.deepEqual([env, execArgv], [undefined, undefined]);
  }
  assert.equal(
    RuntimeLoaderCapabilities.probeHookedCommonJsRequire(() => {
      throw new Error("no thread");
    }),
    undefined,
  );
}
