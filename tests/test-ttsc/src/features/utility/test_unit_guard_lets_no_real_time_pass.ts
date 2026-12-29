import assert from "node:assert/strict";
import { setTimeout as importedTimer } from "node:timers";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { guardUnitTime } from "../../../../utils/src/internal/guardUnitTime";

/**
 * Verifies no period of more than a millisecond ends by itself in a unit case,
 * and that a case ends the one it means.
 *
 * Cases had waited for real timers, so their results depended on the speed of
 * the machine (samchon/ttsc#2350).
 *
 * 1. Start each kind of timer with a turn, which Node gets unchanged, and with a
 *    period, which only the limit of a hung case ends.
 * 2. End periods by their length: the oldest first, an interval more than once, a
 *    cleared one never. A period that never began is refused. End all of them:
 *    one that another one clears or starts meanwhile stays out.
 * 3. Reach the limit with a timer that keeps the thread and with one that does
 *    not, and release all timers.
 * 4. Block a thread for a turn, for a look and for a deadline, in a main and in a
 *    worker thread.
 * 5. End a period of the guard that serves this very case, started through the
 *    global, through each module and through a signal.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped guard wraps the functions the case supplies, and the case reads what Node would have been asked. The fifth part uses the installed guard.
 * @evidence contracts/testing.md#independent-expectations One millisecond, 50 ms and half a minute are the documented bounds, and every order is set up by hand.
 * @evidence contracts/testing.md#distinguishing-cases A turn against a period, a held against a cleared and an unreferenced timer, a timeout against an interval, a completed against an aborted pause, and a main against a worker thread differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. Its timers are records, and the real ones are ended by the case.
 */
export async function test_unit_guard_lets_no_real_time_pass(): Promise<void> {
  // 1.
  const node = createNode(true);
  const { timers, promises, signals } = node.runtime;
  const seen: unknown[] = [];
  const see = (...values: unknown[]): void => void seen.push(...values);
  for (const turn of [undefined, 0, 1, 2 ** 31]) {
    timers.setTimeout(see, turn, "turn");
    assert.equal(node.last().milliseconds, turn);
    timers.setInterval(see, turn, "repeated");
    assert.equal(node.last().milliseconds, turn);
    assert.equal(node.last().repeats, true);
  }
  node.last().run();
  assert.deepEqual(seen.splice(0), ["repeated"]);
  assert.equal(await promises.setTimeout(1, "value"), "value");
  assert.deepEqual(node.pauses.splice(0), [1]);
  signals.timeout(1);
  assert.deepEqual(node.signalled, [1]);
  for (const period of [2, 60_000, 2 ** 31 - 1]) {
    timers.setTimeout(see, period);
    assert.equal(node.last().milliseconds, HANG_MS);
    timers.setInterval(see, period);
    assert.equal(node.last().milliseconds, HANG_MS);
    assert.equal(node.last().repeats, false);
  }
  assert.throws(() => promises.setInterval(2), /wait 2 ms of real time/);
  node.guard.forget();
  assert.equal(node.refused.splice(0).length, 1);

  // 2.
  timers.setTimeout(see, 7, "first", 1);
  const first = node.last();
  timers.setTimeout(see, 8, "other");
  timers.setTimeout(see, 7, "second");
  const cleared = timers.setTimeout(see, 7, "cleared");
  timers.clearTimeout(cleared);
  assert.equal(node.last().stopped, true);
  await node.guard.expire(7);
  assert.deepEqual(seen.splice(0), ["first", 1]);
  assert.equal(first.stopped, true, "an ended timer leaves nothing open");
  await node.guard.expire(7);
  await node.guard.expire(8);
  assert.deepEqual(seen.splice(0), ["second", "other"]);

  const interval = timers.setInterval(see, 7, "beat");
  await node.guard.expire(7);
  await node.guard.expire(7);
  assert.deepEqual(seen.splice(0), ["beat", "beat"]);
  timers.clearInterval(interval);

  timers.setTimeout(() => {
    see("clears");
    timers.clearTimeout(unwanted);
    timers.setTimeout(see, 9, "started");
  }, 8);
  const unwanted = timers.setTimeout(see, 7, "unwanted");
  const beating = timers.setInterval(see, 6, "beat");
  assert.deepEqual(node.guard.expireAll(), [8, 6]);
  assert.deepEqual(seen.splice(0), ["clears", "beat"]);
  assert.deepEqual(node.guard.expireAll(), [6, 9]);
  assert.deepEqual(seen.splice(0), ["beat", "started"]);
  timers.clearInterval(beating);
  assert.deepEqual(node.guard.expireAll(), []);

  // The case may ask before the code under test starts the timer.
  const early = node.guard.expire(9);
  timers.setTimeout(see, 9, "late");
  await early;
  assert.deepEqual(seen.splice(0), ["late"]);

  const never = node.guard.expire(7);
  node.last().run();
  await assert.rejects(never, /end a timer of 7 ms that never began/);
  assert.equal(node.refused.splice(0).length, 1);

  const paused = promises.setTimeout(20, "paused");
  await node.guard.expire(20);
  assert.equal(await paused, "paused");
  const promised = promisify(timers.setTimeout)(20, "promised");
  await node.guard.expire(20);
  assert.equal(await promised, "promised");
  const waited = promises.scheduler.wait(20);
  await node.guard.expire(20);
  await waited;
  const controller = new AbortController();
  const aborted = promises.setTimeout(20, undefined, {
    signal: controller.signal,
  });
  const open = node.last();
  controller.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  assert.equal(open.stopped, true, "an abort releases the timer");

  const signal = signals.timeout(20);
  assert.equal(node.last().kept, false);
  await node.guard.expire(20);
  assert.equal((signal.reason as DOMException).name, "TimeoutError");
  assert.equal(node.refused.length, 0);

  // 3.
  timers.setTimeout(see, 30);
  assert.throws(() => node.last().run(), /wait 30 ms of real time/);
  assert.match(
    node.refused.splice(0)[0]!.stack,
    /test_unit_guard_lets_no_real_time_pass/,
    "the refusal names the code that asked",
  );
  timers.setTimeout(see, 30).unref();
  node.last().run();
  await assert.rejects(
    async () => {
      const gone = node.guard.expire(30);
      node.last().run();
      await gone;
    },
    /never began/,
    "a timer at its limit is no longer held",
  );
  node.refused.length = 0;
  timers.setTimeout(see, 40);
  timers.setInterval(see, 40);
  node.guard.forget();
  assert.deepEqual(
    node.started.filter(
      ({ milliseconds, stopped, ended }) =>
        milliseconds === HANG_MS && !stopped && !ended,
    ),
    [],
  );
  assert.deepEqual(seen, []);

  // 4.
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (const [mainThread, deadline] of [
    [true, HANG_MS],
    [false, undefined],
  ] as const) {
    const thread = createNode(mainThread);
    const { atomics } = thread.runtime;
    for (const [asked, given] of [
      [undefined, undefined],
      [0, 0],
      [1, 1],
      [2, 1],
      [50, 1],
      [51, deadline],
      [2 ** 31, deadline],
    ] as const) {
      thread.outcome = "ok";
      assert.equal(atomics.wait(cell, 0, 0, asked), "ok");
      assert.equal(thread.blocked.pop(), given, `${asked} on ${mainThread}`);
    }
    thread.outcome = "timed-out";
    assert.equal(atomics.wait(cell, 0, 0, 50), "timed-out");
    assert.deepEqual(thread.refused, []);
    if (mainThread)
      assert.throws(
        () => atomics.wait(cell, 0, 0, 51),
        /wait 51 ms of real time/,
      );

    // Async waitAsync holds finite periods longer than a turn via timers.
    for (const turn of [undefined, 0, 1, Infinity]) {
      const immediate = atomics.waitAsync!(cell, 0, 0, turn);
      assert.equal(immediate.async, false);
      assert.equal(thread.asyncWaited.pop(), turn);
    }
    const pendingTimeout = Promise.withResolvers<"ok" | "timed-out">();
    thread.nextAsync = { async: true, value: pendingTimeout.promise };
    const timed = atomics.waitAsync!(cell, 0, 0, 2 ** 31);
    assert.equal(timed.async, true);
    assert.equal(thread.asyncWaited.pop(), undefined);
    assert.equal(thread.last().milliseconds, HANG_MS);
    await thread.guard.expire(2 ** 31);
    assert.equal(await timed.value, "timed-out");

    const pendingNotify = Promise.withResolvers<"ok" | "timed-out">();
    thread.nextAsync = { async: true, value: pendingNotify.promise };
    const woken = atomics.waitAsync!(cell, 0, 0, 75);
    assert.equal(woken.async, true);
    const heldTimer = thread.last();
    pendingNotify.resolve("ok");
    assert.equal(await woken.value, "ok");
    assert.equal(heldTimer.stopped, true);

    const pendingHang = Promise.withResolvers<"ok" | "timed-out">();
    thread.nextAsync = { async: true, value: pendingHang.promise };
    atomics.waitAsync!(cell, 0, 0, 90);
    assert.throws(() => thread.last().run(), /wait 90 ms of real time/);
    thread.refused.length = 0;
  }

  // 5.
  const minute = 60_000;
  for (const start of [setTimeout, importedTimer]) {
    start(see, minute, "installed");
    await expireTimer(minute);
    assert.deepEqual(seen.splice(0), ["installed"]);
  }
  setTimeout(see, minute, "installed");
  assert.deepEqual(expireAllTimers(), [minute]);
  assert.deepEqual(seen.splice(0), ["installed"]);
  const installed = pause(minute, "installed");
  await expireTimer(minute);
  assert.equal(await installed, "installed");
  const limit = AbortSignal.timeout(minute);
  await expireTimer(minute);
  assert.equal(limit.aborted, true);
  if (typeof Atomics.waitAsync === "function") {
    const asyncCell = new Int32Array(new SharedArrayBuffer(8));
    assert.deepEqual(Atomics.waitAsync(asyncCell, 0, 1, minute), {
      async: false,
      value: "not-equal",
    });
    const waited = Atomics.waitAsync(asyncCell, 0, 0, minute);
    assert.equal(waited.async, true);
    await expireTimer(minute);
    assert.equal(await waited.value, "timed-out");

    const notified = Atomics.waitAsync(asyncCell, 1, 0, minute);
    assert.equal(notified.async, true);
    Atomics.notify(asyncCell, 1, 1);
    assert.equal(await notified.value, "ok");
    assert.deepEqual(expireAllTimers(), []);
  }
}

type Runtime = Parameters<typeof guardUnitTime>[0];

/** The limit after which the guard names a hung case. */
const HANG_MS = 30_000;

/** A guard over functions that record what they are asked and never fire. */
function createNode(mainThread: boolean) {
  const started: Timer[] = [];
  const pauses: unknown[] = [];
  const blocked: unknown[] = [];
  const asyncWaited: unknown[] = [];
  const signalled: number[] = [];
  const refused: { deed: string; stack: string }[] = [];
  const start =
    (repeats: boolean) =>
    (
      task: (...rest: unknown[]) => void,
      milliseconds?: number,
      ...rest: unknown[]
    ): Timer => {
      const timer = new Timer(() => task(...rest), milliseconds, repeats);
      started.push(timer);
      return timer;
    };
  const stop = (timer?: Timer): void => {
    if (timer) timer.stopped = true;
  };
  const node = {
    outcome: "ok",
    nextAsync: undefined as
      | { async: false; value: "not-equal" | "timed-out" }
      | { async: true; value: Promise<"ok" | "timed-out"> }
      | undefined,
    started,
    pauses,
    blocked,
    asyncWaited,
    signalled,
    refused,
    last: () => started.at(-1)!,
    runtime: {
      timers: {
        clearInterval: stop,
        clearTimeout: stop,
        setInterval: start(true),
        setTimeout: start(false),
      },
      promises: {
        scheduler: {},
        setInterval: () => assert.fail("a promised interval reaches Node"),
        setTimeout: async (
          milliseconds: unknown,
          value: unknown,
          options?: { signal?: AbortSignal },
        ) => {
          pauses.push(milliseconds);
          options?.signal?.throwIfAborted();
          return value;
        },
      },
      atomics: {
        wait: (...[, , , milliseconds]: unknown[]): string => {
          blocked.push(milliseconds);
          return node.outcome;
        },
        waitAsync: (...[, , , milliseconds]: unknown[]) => {
          asyncWaited.push(milliseconds);
          const next = node.nextAsync;
          node.nextAsync = undefined;
          return next ?? { async: false as const, value: "not-equal" as const };
        },
      },
      signals: {
        timeout: (milliseconds: number) => {
          signalled.push(milliseconds);
          return new AbortController().signal;
        },
      },
      mainThread,
    } as unknown as Runtime,
    guard: undefined as unknown as ReturnType<typeof guardUnitTime>,
  };
  node.guard = guardUnitTime(node.runtime, (deed, stack) => {
    refused.push({ deed, stack });
    throw new Error(deed);
  });
  return node;
}

/** What Node was asked for, with the parts of its timer that the guard uses. */
class Timer {
  public ended = false;
  public kept = true;
  public stopped = false;

  public constructor(
    private readonly task: () => void,
    public readonly milliseconds: number | undefined,
    public readonly repeats: boolean,
  ) {}

  public run(): void {
    this.ended = true;
    this.task();
  }

  public hasRef(): boolean {
    return this.kept;
  }

  public unref(): this {
    this.kept = false;
    return this;
  }
}
