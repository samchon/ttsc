import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import vm from "node:vm";
import type { MessagePort, Worker, WorkerOptions } from "node:worker_threads";

import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that the worker which asks Node how its loader treats a CommonJS
 * module can fail without ending the program or holding it up.
 *
 * The worker runs every preload of the program again. One that works only in
 * the main thread throws there, and Node ends a process for a worker's error
 * that nobody hears. The waiting thread learns of the end only after its wait,
 * which takes up to ten seconds at every start of such a program.
 *
 * 1. Let the worker give each answer in time, and fail after each. Read the
 *    answer, the one wait, the one end of the worker and that its error was
 *    heard.
 * 2. Let it give none in time. Run the script of the second worker as it is, and
 *    close the channel before an answer and after one.
 * 3. Refuse the second thread. The wait then takes its whole time.
 * 4. Read that the first worker keeps the flags and the environment of the
 *    program, since a loader hook of a preload can change the answer
 *    (samchon/ttsc#2724), and that the second one gets none of them.
 * 5. Refuse the first thread. That is no answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The production probe starts authored workers. The first stores its answer where the real one does, and the script of the second runs unchanged.
 * @evidence contracts/testing.md#independent-expectations The three stored numbers stand for a kept, a narrowed and a failed import, and the two waits are written out. An emitter throws an error that nobody hears, as a worker's does.
 * @evidence contracts/testing.md#distinguishing-cases An import that failed is told from a narrowed one, a close from an answer before it, and a probe that silences its worker by dropping the flags fails step 4.
 * @evidence contracts/testing.md#execution-ownership No thread starts, and the case answers each wait itself, so nothing waits. It closes every port that a real worker would have taken.
 */
export function test_loader_probe_survives_a_preload_that_fails_in_its_worker(): void {
  const failures = new TestFailureLedger();
  for (const [name, stored, late, expected, waits, starts] of [
    ["kept", 1, undefined, true, [250], 1],
    ["narrowed", 2, undefined, false, [250], 1],
    ["a failed import", 3, undefined, undefined, [250], 1],
    ["an end without an answer", 0, "close", undefined, [250, 9_750], 2],
    ["a late answer and its end", 0, "answer", true, [250, 9_750], 2],
    ["no second thread", 0, "refuse", undefined, [250, 9_750], 2],
  ] as const)
    failures.row(name, () => {
      const requests: WorkerOptions[] = [];
      const workers: AuthoredWorker[] = [];
      const waited: (number | undefined)[] = [];
      let close: (() => void) | undefined;
      const answer = RuntimeLoaderCapabilities.probeHookedCommonJsRequire(
        (script, options) => {
          requests.push(options);
          if (requests.length === 1) Atomics.store(cell(options), 0, stored);
          else if (late === "refuse") throw new Error("no second thread");
          else close = watch(script, cell(options));
          const worker = new AuthoredWorker();
          workers.push(worker);
          return worker as unknown as Worker;
        },
        (shared, index, value, timeout) => {
          waited.push(timeout);
          if (Atomics.load(shared, index) !== value) return "not-equal";
          if (close === undefined) return "timed-out";
          if (late === "answer") Atomics.store(shared, index, 1);
          close();
          return "ok";
        },
      );
      assert.equal(answer, expected);
      assert.deepEqual([waited, requests.length], [waits, starts]);
      for (const worker of workers) {
        assert.equal(worker.ends, 1);
        // Without a listener this throws.
        worker.emit("error", new Error("a preload needs the main thread"));
      }
      const [first, second] = requests;
      assert.deepEqual(
        [first!.env, first!.execArgv, first!.transferList],
        [undefined, undefined, [first!.workerData.life]],
      );
      first!.workerData.life.close();
      if (second === undefined) return;
      assert.deepEqual(
        [second.env, second.execArgv, second.transferList],
        [{}, [], [second.workerData.witness]],
      );
      (second.workerData.witness as MessagePort).close();
    });
  failures.row("no thread", () =>
    assert.equal(
      RuntimeLoaderCapabilities.probeHookedCommonJsRequire(() => {
        throw new Error("no thread");
      }),
      undefined,
    ),
  );
  failures.throwIfFailed("an answer or the end of its wait was wrong");
}

class AuthoredWorker extends EventEmitter {
  public readonly threadId = 7;
  public ends = 0;

  public terminate(): Promise<number> {
    ++this.ends;
    return Promise.resolve(1);
  }
}

function cell(options: WorkerOptions): Int32Array {
  return options.workerData.answer as Int32Array;
}

/** Run the script of the second worker, and return how the channel closes. */
function watch(script: string, answer: Int32Array): () => void {
  let held = 0;
  const witness = Object.assign(new EventEmitter(), { ref: () => ++held });
  vm.runInNewContext(script, {
    require: (name: string) => {
      assert.equal(name, "node:worker_threads");
      return { workerData: { answer, witness } };
    },
  });
  assert.equal(held, 1, "the thread ends before the channel closes");
  return () => void witness.emit("close");
}
