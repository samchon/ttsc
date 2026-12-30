import Module from "node:module";
import path from "node:path";

import { OpenWork } from "../OpenWork";

/**
 * Observe a condition while its actual owner remains available.
 *
 * Polling schedules inspection without defining a completion deadline. The
 * first inspections are one turn of the event loop apart, since most conditions
 * are met by work this process has queued already, and later ones at most 100
 * ms, so such a condition costs no polling interval. The predicate must accept
 * only a qualified publication. The caller supplies a terminal check for an
 * unmet condition and a cancellation signal, and still owns original
 * process/native joins before releasing observed inputs. Failure keeps its
 * original cause under the named observation. Cancellation stops this
 * observation; it does not certify that an in-flight predicate's underlying
 * operation or its descendants have retired.
 *
 * An owner without a terminal condition limits the unmet inspections by
 * `turns`. Each inspection follows a turn of this process, so a stalled runner
 * uses none of them up, as it would a time limit. 300 turns wait half a
 * minute.
 *
 * An observation is open work until it settles, so the log of a hang names it.
 *
 * `delay` replaces the timer of the later inspections and returns how to cancel
 * one, so the unit of this operation decides when time passes.
 *
 * @evidence contracts/common.md#principled-implementation Only the real predicate result, its actual exception, an owning terminal check, a used up number of unmet inspections or AbortSignal settles observation; clock age supplies no result.
 * @evidence contracts/common.md#clear-and-simple-design One predicate loop owns its polling handle and abort listener; callers retain their concrete producer and restoration operations.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Calls original callbacks and the supported AbortSignal without synthetic progress or foreign-method replacement; `delay` is an explicit parameter, so no test replaces the global timer.
 * @evidence contracts/common.md#meaningful-documentation Explains terminal checks, the inspection limit, original causes and the distinction between cancelling observation and retiring its producer.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The operation schedules JavaScript callbacks and observes AbortSignal; caller predicates own native paths, process generations and platform capabilities.
 * @evidence contracts/performance.md#efficient-algorithms Serial predicate calls retain one scheduled turn or timer and one abort listener per observation, and after 32 turns the interval doubles from 5 to 100 ms; predicate cost remains with the concrete caller.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Predicates may observe different effectful owners and are not memoized or shared; each caller controls its own lifetime.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Completion, failure and abort clear the pending turn or timer and the listener once. A predicate already executing remains its underlying owner's responsibility and cannot rearm polling after settlement.
 */
export function waitFor(
  predicate: () => boolean | Promise<boolean>,
  what: string,
  owner: {
    check?: () => void;
    delay?: (inspect: () => void, milliseconds: number) => () => void;
    signal?: AbortSignal;
    turns?: number;
  } = {},
): Promise<void> {
  const delay = owner.delay ?? scheduleWaitDelay;
  const ended = OpenWork.begin(`a wait that fails as "${what}"`);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let cancel: (() => void) | undefined;
    let interval = 5;
    let unmet = 0;
    const settle = (failed: boolean, cause?: unknown): void => {
      if (settled) return;
      settled = true;
      ended();
      cancel?.();
      owner.signal?.removeEventListener("abort", abort);
      if (failed) reject(new Error(what, { cause }));
      else resolve();
    };
    const abort = (): void => settle(true, owner.signal?.reason);
    const again = (): void => {
      if (unmet <= IMMEDIATE_TURNS) {
        const turn = setImmediate(() => void inspect());
        cancel = () => clearImmediate(turn);
        return;
      }
      cancel = delay(() => void inspect(), interval);
      interval = Math.min(interval * 2, 100);
    };
    const inspect = async (): Promise<void> => {
      if (settled) return;
      try {
        owner.signal?.throwIfAborted();
        if (await predicate()) settle(false);
        else if (!settled) {
          owner.check?.();
          if (++unmet === owner.turns)
            throw new Error(`unmet in ${unmet} inspections`);
          if (!settled) again();
        }
      } catch (cause) {
        settle(true, cause);
      }
    };
    owner.signal?.addEventListener("abort", abort, { once: true });
    void inspect();
  });
}

/**
 * Space one inspection by `milliseconds`, returning a cancellation disposer.
 *
 * Outside a unit worker where `guardUnitTime` holds timers longer than 1 ms,
 * schedules one native timer directly. Inside a guarded unit worker, steps in 1
 * ms turns so observations still progress.
 *
 * @evidence contracts/common.md#principled-implementation Chooses a single timer or 1 ms turns strictly from whether `guardUnitTime` is active and whether `milliseconds` exceeds 1 ms.
 * @evidence contracts/common.md#clear-and-simple-design Explicit optional timer and clock arguments allow pure unit tests without replacing globals.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No global timer is replaced; cancelling always clears the current pending timer.
 * @evidence contracts/common.md#meaningful-documentation States both guarded and unguarded modes and the cancellation return value.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Uses portable timer and monotonic clock callbacks.
 * @evidence contracts/performance.md#efficient-algorithms One timer allocation unguarded; one active timer at a time when stepped.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each delay schedules a fresh timer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains only the current timer handle until it fires or is cancelled.
 */
export function scheduleWaitDelay(
  inspect: () => void,
  milliseconds: number,
  options?: {
    guarded?: boolean;
    start?: typeof setTimeout;
    stop?: typeof clearTimeout;
    now?: () => number;
  },
): () => void {
  const guarded = options?.guarded ?? isUnitTimeGuarded();
  const start = options?.start ?? setTimeout;
  const stop = options?.stop ?? clearTimeout;
  if (!guarded || milliseconds <= 1) {
    const timer = start(inspect, milliseconds);
    return () => stop(timer);
  }
  const now = options?.now ?? (() => performance.now());
  const end = now() + milliseconds;
  const turn = (): NodeJS.Timeout =>
    start(() => {
      if (now() >= end) inspect();
      else timer = turn();
    }, 1);
  let timer = turn();
  return () => stop(timer);
}

const UNIT_GUARD = path.resolve(
  import.meta.dirname,
  "installUnitProcessGuard.cjs",
);

function isUnitTimeGuarded(): boolean {
  return (
    (Module as unknown as { _cache?: Record<string, unknown> })._cache?.[
      UNIT_GUARD
    ] !== undefined
  );
}

/** Inspections that follow each other by a turn of the event loop alone. */
const IMMEDIATE_TURNS = 32;
