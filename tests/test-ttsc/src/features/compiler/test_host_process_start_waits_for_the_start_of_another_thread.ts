import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { Worker } from "node:worker_threads";

import { HostProcessStart } from "../../../../../packages/ttsc/src/compiler/internal/HostProcessStart";

/**
 * Verifies resident hosts of one process start one after the other.
 *
 * A Windows host started while another thread starts one receives the pipes of
 * that one and keeps them open (samchon/ttsc#2880).
 *
 * 1. Start with a free lock: it is taken during the start and free afterwards,
 *    also when the start throws.
 * 2. Start while another thread holds the lock: the start runs only after that
 *    thread has finished and released it. A start that must not block its loop
 *    returns at once instead, and a release wakes every waiter.
 * 3. Hand the lock on to a thread: that thread's data yields the very same shared
 *    memory, both threads then know that the other can start hosts, and the
 *    data of foreign code yields none.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped function runs a recorded start, and a real second thread holds the lock it waits for.
 * @evidence contracts/testing.md#independent-expectations The other thread marks its own end before it releases, so the mark a start sees tells whether it waited.
 * @evidence contracts/testing.md#distinguishing-cases A free lock, a start that throws and a lock another thread holds stand beside each other.
 * @evidence contracts/testing.md#execution-ownership In-process unit with one short worker thread that is joined; the start is a function of the case and creates no process.
 */
export async function test_host_process_start_waits_for_the_start_of_another_thread(): Promise<void> {
  const lock = new Int32Array(new SharedArrayBuffer(4));
  const child = {} as ChildProcess;

  // 1. A free lock.
  const seen: unknown[] = [];
  const options = { cwd: "/x" };
  const start = HostProcessStart.alone(lock, (...request) => {
    seen.push([...request, Atomics.load(lock, 0)]);
    return child;
  });
  assert.equal(start("/host", ["serve"], options), child);
  assert.deepEqual(seen, [["/host", ["serve"], options, 1]]);
  assert.equal(Atomics.load(lock, 0), 0);
  const failing = HostProcessStart.alone(lock, () => {
    throw new Error("no such host");
  });
  assert.throws(() => failing("/host", [], {}), /no such host/);
  assert.equal(Atomics.load(lock, 0), 0);

  // 2. A lock held by another thread, which releases it once this one waits.
  Atomics.store(lock, 0, 1);
  const ended = new Int32Array(new SharedArrayBuffer(4));
  const other = new Worker(
    `const { ended, lock } = require("node:worker_threads").workerData;
     Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
     Atomics.store(ended, 0, 1);
     Atomics.store(lock, 0, 0);
     Atomics.notify(lock, 0);`,
    { eval: true, workerData: { ended, lock } },
  );
  const joined = new Promise((resolve, reject) => {
    other.once("exit", resolve);
    other.once("error", reject);
  });
  let after = 0;
  HostProcessStart.alone(lock, () => {
    after = Atomics.load(ended, 0);
    return child;
  })("/host", [], {});
  assert.equal(after, 1, "the start ran beside that of another thread");
  await joined;

  // A start of a loop that must run on takes a free lock at once. Its release
  // wakes every waiter, since the first one may be a blocked loop.
  let waiters: Promise<string>[] = [];
  let taken = 0;
  const first = HostProcessStart.whenFree(lock, () => {
    taken = Atomics.load(lock, 0);
    waiters = [1, 2].map(async () => Atomics.waitAsync(lock, 0, 1, 5_000).value);
    return child;
  });
  assert.equal(taken, 1);
  assert.equal(await first, child);
  assert.deepEqual(await Promise.all(waiters), ["ok", "ok"]);
  await assert.rejects(
    HostProcessStart.whenFree(lock, () => {
      throw new Error("no such host");
    }),
    /no such host/,
  );
  // With a taken lock the call returns, and the start follows the release.
  Atomics.store(lock, 0, 1);
  let released = false;
  const second = HostProcessStart.whenFree(lock, () => released);
  released = true;
  Atomics.store(lock, 0, 0);
  Atomics.notify(lock, 0);
  assert.equal(await second, true);
  assert.equal(Atomics.load(lock, 0), 0);

  // 3. The data of a thread, cloned as a worker receives it.
  const own = new Int32Array(new SharedArrayBuffer(8));
  assert.equal(HostProcessStart.shared(own), false);
  const data = structuredClone(HostProcessStart.handOn({ question: "x" }, own));
  assert.equal(data.question, "x");
  const received = HostProcessStart.received(data)!;
  Atomics.store(received, 0, 1);
  assert.equal(Atomics.load(own, 0), 1);
  assert.deepEqual([own, received].map(HostProcessStart.shared), [true, true]);
  for (const foreign of [
    undefined,
    null,
    "text",
    new Int32Array(1),
    { hostStartLock: true },
  ])
    assert.equal(HostProcessStart.received(foreign), undefined);
}
