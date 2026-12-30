import fs from "node:fs";

import { isMissingPathError } from "../system/path/isMissingPathError";

/**
 * Files and directories whose modification time tells other process tables that
 * their owner still runs.
 *
 * Nobody can ask a process of another table, such as one in another container.
 * It renews its claims once a day, and a claim nobody renewed for a month is
 * given up. The two ages come from different clocks, though: a machine that
 * sleeps, a paused container and a corrected clock all let the wall time pass
 * without the owner's timer. One old date is therefore only a suspicion. The
 * collector writes the moment of its suspicion into the date itself, and gives
 * the claim up when a later pass still finds that mark after two days. An owner
 * that woke meanwhile has replaced it.
 *
 * The mark is that moment moved 20 years back. It needs no file beside the
 * claim, and it stays older than every limit, so an earlier version still sees
 * an old claim.
 *
 * @evidence contracts/common.md#principled-implementation A claim ends by a missed renewal after the suspicion, not by the wall time that passed before it, so an owner that could not run in that time keeps its claim.
 * @evidence contracts/common.md#clear-and-simple-design One namespace holds both sides of the renewal, the owner's and the collector's; its callers decide what a claim protects.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a failed renewal nor a failed mark is taken for an ended owner.
 * @evidence contracts/common.md#meaningful-documentation The prose states whom a renewal addresses, why one old date proves nothing and how the mark is written.
 * @evidence contracts/portability.md#os-neutral-implementation Node reads and sets modification times alike on every platform, and the mark lies after 1970, where every file system can store it.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups the operations; each states its own cost.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Renewals and observations are current effects.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One timer serves all claims. It starts with the first, never keeps the process alive, and stops when the last claim is removed.
 */
export namespace RenewedClaim {
  /**
   * Renew `file`, a claim this process has just written, until it is gone or
   * {@link remove} is called.
   *
   * @evidence contracts/common.md#principled-implementation The claim was written now, so the next renewal is due in a day.
   * @evidence contracts/common.md#clear-and-simple-design One entry and one shared timer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Adding a claim creates nothing for the caller.
   * @evidence contracts/common.md#meaningful-documentation The summary states the precondition and both ends.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A map entry and a timer touch no operating system interface.
   * @evidence contracts/performance.md#efficient-algorithms One map write.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each claim is its own effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The entry stays until the claim is removed or found missing.
   */
  export function add(file: string): void {
    claims.set(file, Date.now());
    timer ??= setInterval(renew, TICK_MS).unref();
  }

  /**
   * Stop renewing `file`.
   *
   * @evidence contracts/common.md#principled-implementation A released claim must not look owned any longer.
   * @evidence contracts/common.md#clear-and-simple-design One entry goes; when the map becomes empty the shared timer is cleared too.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The file stays its owner's to delete.
   * @evidence contracts/common.md#meaningful-documentation The summary states the whole effect.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A map entry touches no operating system interface.
   * @evidence contracts/performance.md#efficient-algorithms One map deletion and at most one timer cancellation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Removal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The entry of the claim is freed, and the shared interval timer stops when no claims remain.
   */
  export function remove(file: string): void {
    claims.delete(file);
    if (claims.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  /**
   * Renew every claim whose last renewal is a day away on the wall clock, in
   * either direction, because a clock can be set back too. The timer asks every
   * ten minutes, so an owner that slept or whose clock was corrected renews
   * soon after. A refused renewal is tried again at the next tick; only a claim
   * that is gone is forgotten.
   *
   * @param now Current time in milliseconds.
   * @param write Sets the access and modification time of a path, not following
   *   a link.
   * @evidence contracts/common.md#principled-implementation The wall clock decides because collectors read it; the short tick bounds the delay that a monotonic timer adds after a sleep.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the claims, with the clock and the write as parameters.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal, such as of a network volume that was away, never ends the renewal.
   * @evidence contracts/common.md#meaningful-documentation The prose states when a renewal is due and what each failure means.
   * @evidence contracts/portability.md#os-neutral-implementation Only the missing path is told apart, by Node's error code.
   * @evidence contracts/performance.md#efficient-algorithms One comparison for each claim every ten minutes and one metadata write a day.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A renewal is an effect.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Missing claims leave the map.
   */
  export function renew(
    now: number = Date.now(),
    write: (file: string, time: Date) => void = setTime,
  ): void {
    for (const [file, renewed] of claims) {
      if (Math.abs(now - renewed) < RENEWAL_MS) continue;
      try {
        write(file, new Date(now));
        claims.set(file, now);
      } catch (error) {
        if (isMissingPathError(error)) remove(file);
      }
    }
  }

  /**
   * Whether the claim `file` of another process table can be given up. The
   * first call that finds it a month old answers false and marks it; a call
   * more than two days later answers true if the mark still stands.
   *
   * @param now Current time in milliseconds.
   * @evidence contracts/common.md#principled-implementation Two days without a renewal after the mark are twice the owner's period, measured while both sides could run.
   * @evidence contracts/common.md#clear-and-simple-design The date alone tells the three states: renewed, old and marked.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable date and a refused mark keep the claim. A date that merely resembles a mark, before this rule existed or in the future, is marked like any other.
   * @evidence contracts/common.md#meaningful-documentation The prose states what the first and the later call answer.
   * @evidence contracts/portability.md#os-neutral-implementation Node reads and sets the time on every platform without following a link.
   * @evidence contracts/performance.md#efficient-algorithms One stat, and one metadata write for each suspicion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The date changes with time and is read for each decision.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A claim nobody renews ends with the second pass after its month; the mark needs no cleanup.
   */
  export function abandoned(file: string, now: number = Date.now()): boolean {
    try {
      const written = fs.lstatSync(file).mtimeMs;
      if (now - written <= SILENCE_MS) return false;
      const suspected = written + MARK_MS;
      if (suspected >= FIRST_MARK_MS && suspected <= now)
        return now - suspected > GRACE_MS;
      setTime(file, new Date(now - MARK_MS));
    } catch {
      // Kept: an unreadable date proves nothing.
    }
    return false;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a claim lives without a renewal before it is suspected. */
const SILENCE_MS = 30 * DAY_MS;

/** How old a claim grows before its owner renews it. */
const RENEWAL_MS = DAY_MS;

/** How often the owner looks whether a renewal is due. */
const TICK_MS = 10 * 60 * 1000;

/** How long an owner has to answer a suspicion. */
const GRACE_MS = 2 * RENEWAL_MS;

/** How far before the suspicion its mark lies. */
const MARK_MS = 20 * 365 * DAY_MS;

/** No version marked anything before this moment. */
const FIRST_MARK_MS = Date.UTC(2026, 0, 1);

/** This process's claims and when each was last renewed. */
const claims = new Map<string, number>();

/** The timer behind {@link RenewedClaim.renew}. */
let timer: NodeJS.Timeout | undefined;

function setTime(file: string, time: Date): void {
  fs.lutimesSync(file, time, time);
}
