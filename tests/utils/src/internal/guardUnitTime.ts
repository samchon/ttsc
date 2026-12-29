import { AsyncLocalStorage } from "node:async_hooks";
import type * as timersPromises from "node:timers/promises";
import { promisify } from "node:util";

/**
 * Keep real time from passing for the unit cases of a thread.
 *
 * A timer or a limited wait of more than one millisecond never ends by itself.
 * A deadline that only ends a hung case therefore changes nothing, whatever the
 * machine's speed, and a case that needs time to pass gets no further. The
 * guard names such a wait after half a minute, which is a limit for a hung case
 * itself. Up to one millisecond is a turn: it lets other work run, and no
 * result can depend on its length.
 *
 * A case that tests a period ends it with `expire` at a moment of its own
 * choice. The timer then does what it would have done after that period. A case
 * that tests what a long time leaves alone ends every one with `expireAll`.
 *
 * A timer that no longer keeps the thread alive is not named, because the case
 * does not wait for it.
 *
 * A blocked thread can only look at a lock or a file again and again. A pause
 * between two looks, at most 50 ms, is shortened to a turn, so only what the
 * thread sees can end its wait. A longer blocking wait is a deadline. A worker
 * thread gets none, because one that waits between two beats must stay silent
 * until its owner ends it.
 *
 * @param runtime The functions of the thread through which time passes.
 * @param refuse Records the refused deed with the code that asked, and throws.
 * @evidence contracts/common.md#principled-implementation A period of these functions never ends by time, so an outcome that needs one cannot be reached at all instead of being noticed by its duration. Only a case ends one, and it names the period. A loop that reads the clock is not seen here.
 * @evidence contracts/common.md#clear-and-simple-design One record holds every longer period, whichever function started it. A turn, a look of a blocked thread and a period are told apart by their length alone.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No caller, file or period is an exception. The original functions serve a turn, so its order and its errors stay Node's own.
 * @evidence contracts/common.md#meaningful-documentation States what becomes of a deadline and of a pause, what a turn is, and how a case ends a period.
 * @evidence contracts/portability.md#os-neutral-implementation Node's timers and Atomics behave the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms A timer costs one entry, and a case that never waits is not slowed. Ending a period searches the few timers of one case.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every timer belongs to its own caller.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The timers of a case are released when the next one begins or the last one has ended.
 */
export function guardUnitTime(
  runtime: IRuntime,
  refuse: (deed: string, stack: string) => never,
): {
  /**
   * End the oldest timer of exactly this period, as soon as there is one. An
   * interval goes on and can be ended again.
   */
  expire(milliseconds: number): Promise<void>;
  /**
   * End every timer that runs now, once each and the oldest first, and return
   * their periods. One that an earlier one cleared or started is left out.
   */
  expireAll(): number[];
  /**
   * Release the timers of the cases before this call. A settled case may leave
   * a deadline, which must neither keep the thread nor be named.
   */
  forget(): void;
} {
  const { atomics, mainThread, promises, signals, timers } = runtime;
  const { clearTimeout: stop, setInterval: repeat, setTimeout: start } = timers;
  const { setTimeout: pause } = promises;
  const { timeout: abortAfter } = signals;
  const { wait, waitAsync } = atomics;

  const held = new Map<NodeJS.Timeout, IPeriod>();
  const waiters: IWaiter[] = [];
  let generation = 0;
  /** Refuse a deed later, with the stack of the code that asks for it now. */
  const teller = (deed: string): (() => never) => {
    const { stack } = new Error("It was asked for here");
    return () => refuse(deed, String(stack));
  };
  const waiting = (milliseconds: unknown): (() => never) =>
    teller(`wait ${Number(milliseconds)} ms of real time`);
  const hold = (
    milliseconds: unknown,
    repeats: boolean,
    run: () => void,
  ): NodeJS.Timeout => {
    const tell = waiting(milliseconds);
    const timer = start(() => {
      if (held.delete(timer) && timer.hasRef()) tell();
    }, HANG_MS);
    const period = Number(milliseconds);
    held.set(timer, {
      milliseconds: period,
      repeats,
      run: AsyncLocalStorage.bind(run),
    });
    for (let index = 0; index < waiters.length; ) {
      if (waiters[index]!.milliseconds === period)
        waiters.splice(index, 1)[0]!.wake();
      else ++index;
    }
    return timer;
  };
  const clear = (timer: Parameters<typeof stop>[0]): void => {
    held.delete(timer as NodeJS.Timeout);
    stop(timer);
  };
  /** Do now what a timer would have done after its period. */
  const end = (timer: NodeJS.Timeout, period: IPeriod): void => {
    if (!period.repeats) clear(timer);
    period.run();
  };

  const heldPause = async <T>(
    milliseconds?: number,
    value?: T,
    options?: Parameters<typeof pause>[2],
  ): Promise<T> => {
    const signal = options?.signal;
    if (lasts(milliseconds) && !signal?.aborted) {
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = hold(milliseconds, false, resolve);
      if (options?.ref === false) timer.unref();
      const abort = (): void => resolve();
      signal?.addEventListener("abort", abort, { once: true });
      await promise;
      signal?.removeEventListener("abort", abort);
      clear(timer);
      // Node's own function ends the pause, also with its error of an abort.
      return pause(0, value, options);
    }
    return pause(milliseconds, value, options);
  };
  timers.setTimeout = Object.assign(
    (task: (...rest: unknown[]) => void, milliseconds?: number, ...rest: []) =>
      lasts(milliseconds)
        ? hold(milliseconds, false, () => task(...rest))
        : start(task, milliseconds, ...rest),
    { [promisify.custom]: heldPause },
  ) as unknown as typeof start;
  timers.setInterval = ((
    task: (...rest: unknown[]) => void,
    milliseconds?: number,
    ...rest: []
  ) =>
    lasts(milliseconds)
      ? hold(milliseconds, true, () => task(...rest))
      : repeat(task, milliseconds, ...rest)) as unknown as typeof repeat;
  timers.clearTimeout = clear;
  timers.clearInterval = clear;
  promises.setTimeout = heldPause;
  promises.setInterval = (milliseconds) => waiting(milliseconds)();
  promises.scheduler.wait = (milliseconds, options) =>
    heldPause(milliseconds, undefined, options);
  signals.timeout = (milliseconds) => {
    if (!lasts(milliseconds)) return abortAfter(milliseconds);
    const controller = new AbortController();
    // Node's own timer of such a signal does not keep the thread either.
    hold(milliseconds, false, () =>
      controller.abort(
        new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
      ),
    ).unref();
    return controller.signal;
  };
  atomics.wait = ((
    cell: Int32Array,
    index: number,
    value: number,
    milliseconds?: number,
  ) => {
    if (!waitsLong(milliseconds)) return wait(cell, index, value, milliseconds);
    if (Number(milliseconds) <= LOOK_MS) return wait(cell, index, value, 1);
    const tell = waiting(milliseconds);
    const outcome = wait(cell, index, value, mainThread ? HANG_MS : undefined);
    return outcome === "timed-out" ? tell() : outcome;
  }) as unknown as typeof wait;
  if (waitAsync !== undefined)
    atomics.waitAsync = ((
      cell: Int32Array,
      index: number,
      value: number,
      milliseconds?: number,
    ) => {
      if (!waitsLong(milliseconds))
        return waitAsync(cell, index, value, milliseconds);
      const pending = waitAsync(cell, index, value, undefined);
      if (!pending.async) return pending;
      const { promise, reject, resolve } = Promise.withResolvers<
        "ok" | "timed-out"
      >();
      let settled = false;
      const timer = hold(milliseconds, false, () => {
        if (settled) return;
        settled = true;
        resolve("timed-out");
      });
      pending.value.then(
        (outcome) => {
          clear(timer);
          if (settled) return;
          settled = true;
          resolve(outcome);
        },
        (error: unknown) => {
          clear(timer);
          if (settled) return;
          settled = true;
          reject(error);
        },
      );
      return { async: true, value: promise };
    }) as unknown as typeof waitAsync;

  return {
    expire: async (milliseconds) => {
      const tell = teller(`end a timer of ${milliseconds} ms that never began`);
      const ownerGeneration = generation;
      let hung = false;
      let forgotten = false;
      let waiter: IWaiter | undefined;
      let resolveWait: (() => void) | undefined;
      const wake = (): void => {
        if (waiter !== undefined) {
          const index = waiters.indexOf(waiter);
          if (index !== -1) waiters.splice(index, 1);
          waiter = undefined;
        }
        const resolve = resolveWait;
        resolveWait = undefined;
        resolve?.();
      };
      const cancel = (): void => {
        forgotten = true;
        wake();
      };
      const limit = start(() => {
        hung = true;
        wake();
      }, HANG_MS);
      const find = (): [NodeJS.Timeout, IPeriod] | undefined => {
        for (const entry of held)
          if (entry[1].milliseconds === milliseconds) return entry;
        return undefined;
      };
      try {
        await new Promise<void>((resolve) => setImmediate(resolve));
        while (!hung && !forgotten && generation === ownerGeneration) {
          const found = find();
          if (found !== undefined) return end(found[0], found[1]);
          await new Promise<void>((resolve) => {
            resolveWait = resolve;
            waiter = { milliseconds, wake, cancel };
            waiters.push(waiter);
          });
          if (hung || forgotten || generation !== ownerGeneration) break;
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        if (hung && !forgotten && generation === ownerGeneration) tell();
      } finally {
        wake();
        stop(limit);
      }
    },
    expireAll: () =>
      [...held].flatMap(([timer, period]) => {
        if (!held.has(timer)) return [];
        end(timer, period);
        return [period.milliseconds];
      }),
    forget: () => {
      ++generation;
      for (const waiter of waiters.splice(0)) waiter.cancel();
      for (const timer of held.keys()) stop(timer);
      held.clear();
    },
  };
}

/** Whether Node waits longer than a turn; it takes a longer period for one. */
function lasts(milliseconds: unknown): boolean {
  const period = Number(milliseconds);
  return period > 1 && period <= 0x7fffffff;
}

/** Whether a finite Atomics wait lasts longer than a turn. */
function waitsLong(milliseconds: unknown): boolean {
  const period = Number(milliseconds);
  return Number.isFinite(period) && period > 1;
}

/** Far longer than a unit case takes, and shorter than the pool lets one hang. */
const HANG_MS = 30_000;

/** The longest pause between two looks of a blocked thread at a lock. */
const LOOK_MS = 50;

/** What a held timer was started with. */
interface IPeriod {
  milliseconds: number;
  repeats: boolean;
  run: () => void;
}

/** One suspended `expire(milliseconds)` call waiting for a matching timer. */
interface IWaiter {
  milliseconds: number;
  wake: () => void;
  cancel: () => void;
}

/** The functions through which a thread lets time pass; each is replaced. */
interface IRuntime {
  /** The global object, whose timers most code calls. */
  timers: {
    clearInterval: typeof clearInterval;
    clearTimeout: typeof clearTimeout;
    setInterval: typeof setInterval;
    setTimeout: typeof setTimeout;
  };
  /** The module `node:timers/promises`. */
  promises: Pick<
    typeof timersPromises,
    "scheduler" | "setInterval" | "setTimeout"
  >;
  atomics: Pick<typeof Atomics, "wait"> &
    Partial<Pick<typeof Atomics, "waitAsync">>;
  signals: Pick<typeof AbortSignal, "timeout">;
  /** A worker thread can wait without a limit, since its owner ends it. */
  mainThread: boolean;
}
