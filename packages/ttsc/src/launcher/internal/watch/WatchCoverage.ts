import fs from "node:fs";

import type { afterDelay } from "../../../internal/afterDelay";
import { retainWatchRetries } from "./retainWatchRetries";

/**
 * What a watch does not hear at present: what failed since the last refresh
 * began, the watches the system ended, and the attempts to open those again.
 *
 * The lanes of a topology open and close their own watches. They tell this
 * owner when one ends and ask it whether to open it again at once. It decides
 * when everything that is still closed is looked at again, and whether a loss
 * is new.
 *
 * @evidence contracts/common.md#principled-implementation A loss stands until a refresh begins, and an ended watch until an event, a build or its withdrawal. Both are recorded where they happen and never guessed from the time that passed.
 * @evidence contracts/common.md#clear-and-simple-design The state of a loss has one owner. The lanes keep their handles, and the topology keeps what each loss means for a build.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A repeated loss is only not told again. It stays recorded, so no answer calls the coverage complete.
 * @evidence contracts/common.md#meaningful-documentation The prose names what is owned here and what stays with the lanes.
 * @evidence contracts/portability.md#os-neutral-implementation The rule is the same for every backend. Locations keep the spelling their lane registered.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The members own the lookups and the delays.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work No result of another computation is kept.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One location per ended watch, one line per loss while watches are opened again, and one timer. Closing releases all of them.
 */
export class WatchCoverage {
  /**
   * What failed or stayed unwatched since the last refresh began. What a
   * missing watch did not tell can be found by comparing. A decision that
   * failed leaves something only a refresh repairs, and it outweighs a watch.
   */
  private missed: "decision" | "watch" | undefined = "decision";

  /**
   * The watches the system ended, by lane and location, until an event, a build
   * or withdrawal. Each was opened again at once (`end`), and one that did not
   * stay open is tried later (`reopenLater`).
   */
  private readonly endedWatches = {
    compiler: new Set<string>(),
    file: new Set<string>(),
    plugin: new Set<string>(),
    "project-input": new Set<string>(),
  };

  /** The attempts to open what is still closed, while there is any. */
  private reopening: Reopening | undefined;
  private closed = false;

  /**
   * @param props.later Starts the delay before the next look.
   * @param props.reopen Opens what is still closed in every lane. False says
   *   that nothing was closed, undefined that the look failed.
   * @param props.onLoss Receives every loss that is new.
   */
  public constructor(
    private readonly props: {
      later: typeof afterDelay;
      reopen: (lanes: ReadonlySet<Lane>) => boolean | undefined;
      onLoss: (location: string, error: unknown, reload?: true) => void;
      exists?: (location: string) => boolean;
    },
  ) {}

  /** Whether nothing failed since the last refresh began. */
  public get stands(): boolean {
    return this.missed === undefined;
  }

  /** Whether comparing the inputs finds everything that was not told. */
  public get comparable(): boolean {
    return this.missed !== "decision";
  }

  /** Whether an attempt is under way, or what it asked for is. */
  public get trying(): boolean {
    return this.reopening?.trying === true;
  }

  /** The watches the system ended, by lane and location. */
  public get ended(): Readonly<Record<Lane, ReadonlySet<string>>> {
    return this.endedWatches;
  }

  /**
   * Forget what was lost, since a refresh registers every lane again. Whatever
   * fails again says so. The answer to that refresh can end the loss for the
   * caller, so a later one is new (samchon/ttsc#3979).
   *
   * @evidence contracts/common.md#principled-implementation The caller registers every lane after this call, so a loss that still stands is recorded again.
   * @evidence contracts/common.md#clear-and-simple-design One call starts the record of a refresh.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The ended watches stay recorded, because a refresh alone does not prove that one stays open.
   * @evidence contracts/common.md#meaningful-documentation The prose states why the former loss ends and why a later one is told again.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidence contracts/performance.md#efficient-algorithms One assignment and the clearing of the told losses.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The losses told since the former refresh are released.
   */
  public begin(): void {
    this.missed = undefined;
    this.reopening?.told.clear();
  }

  /**
   * Record that a decision failed whose error the caller passes on itself.
   *
   * @evidence contracts/common.md#principled-implementation A refresh that throws leaves its registration incomplete, which only another refresh repairs.
   * @evidence contracts/common.md#clear-and-simple-design The record is separate from telling, which the thrown error does.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The error is not told a second time as a loss.
   * @evidence contracts/common.md#meaningful-documentation The sentence states who reports the error.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One assignment.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired.
   */
  public withdraw(): void {
    this.missed = "decision";
  }

  /**
   * Tell a failure after which a change may stay unheard.
   *
   * @param location What is not heard.
   * @param error Why.
   * @param reload Set where what stays unheard can change what a build runs
   *   with.
   * @param cause Whether only a watch is missing.
   * @evidence contracts/common.md#principled-implementation A failed decision outweighs a missing watch in either order. The record is made whether or not the loss is told.
   * @evidence contracts/common.md#clear-and-simple-design Every lane records and tells a loss through this one member.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a line that was told already is left out. The coverage stays withdrawn.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what each fact means for the caller.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The location and the error pass through unchanged.
   * @evidence contracts/performance.md#efficient-algorithms One lookup by location and error.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One line per distinct loss, and only while watches are opened again.
   */
  public lost(
    location: string,
    error: unknown,
    reload?: true,
    cause: "decision" | "watch" = "decision",
  ): void {
    if (this.missed !== "decision") this.missed = cause;
    if (this.isNew(`${location}\0${String(error)}`, reload))
      this.props.onLoss(location, error, reload);
  }

  /**
   * Whether a loss was not told yet while closed watches are opened again. No
   * refresh began since it was told, so the former one still stands, and its
   * caller goes on reading everything. Told once more it would only repeat its
   * line (samchon/ttsc#3803).
   *
   * @param loss What names the loss.
   * @param reload Whether the loss reaches what selects the execution. The
   *   former one does not cover that if it reached only sources.
   * @evidence contracts/common.md#principled-implementation A loss that reaches more than the told one is new. A loss that reaches less is covered by it.
   * @evidence contracts/common.md#clear-and-simple-design One question answers and records, so no caller keeps a list of its own.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without attempts under way every loss is new.
   * @evidence contracts/common.md#meaningful-documentation The prose states why a repeated loss is not told.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The name is compared as it was supplied.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup and at most one insertion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The names live until a refresh begins or the attempts end.
   */
  public isNew(loss: string, reload = false): boolean {
    const { reopening } = this;
    if (reopening === undefined) return true;
    const told = reopening.told.get(loss);
    if (told === true || told === reload) return false;
    reopening.told.set(loss, reload);
    return true;
  }

  /**
   * Whether a refused watch is only waited for: the system ended it, and what
   * it watched is missing. It is still wanted until a build reports the members
   * without it, so its watch counts as missing.
   *
   * @param lane Whose watch was refused.
   * @param location What it watched.
   * @param stands Looks whether the location is there. It is asked only for a
   *   watch the system ended.
   * @evidence contracts/common.md#principled-implementation The absence was decided when the watch ended, so the refusal tells nothing new. A location that stands was refused for another reason, which the caller tells.
   * @evidence contracts/common.md#clear-and-simple-design The caller supplies the look, because a file and a directory are looked at differently.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The watch is recorded as missing, so the coverage does not look complete.
   * @evidence contracts/common.md#meaningful-documentation The prose states both conditions and what the answer leaves recorded.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The supplied look owns the platform behavior.
   * @evidence contracts/performance.md#efficient-algorithms One set lookup, and one look only for an ended watch.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The present state is asked each time.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is acquired.
   */
  public awaits(
    lane: Lane,
    location: string,
    stands: (location: string) => boolean,
  ): boolean {
    if (!this.endedWatches[lane].has(location) || stands(location))
      return false;
    this.missed ??= "watch";
    return true;
  }

  /**
   * Record a watch the system ended after it was open, and look later whether
   * it is open again.
   *
   * Every edit below it until then would start no build, so it is opened again
   * at once. One that ends again without an event in between waits for
   * `reopenLater`: a backend that ends every watch it opens would otherwise
   * keep this thread busy.
   *
   * @param lane Whose watch ended.
   * @param location What it watched.
   * @param gone Whether its directory went. Each such end is a new change, so
   *   the watch is opened again each time.
   * @returns Whether to open it again at once.
   * @evidence contracts/common.md#principled-implementation The first end since the last event is answered at once and any further one later, so neither an edit nor the thread is lost.
   * @evidence contracts/common.md#clear-and-simple-design The caller opens its own watch. This member only decides when.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A backend that keeps ending its watches is not given up. The later looks go on.
   * @evidence contracts/common.md#meaningful-documentation The prose states both risks and the exception.
   * @evidence contracts/portability.md#os-neutral-implementation The rule asks for no backend, and any of them can end a watch.
   * @evidence contracts/performance.md#efficient-algorithms One set lookup and insertion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One location per ended watch until an event, a build or its withdrawal.
   */
  public end(lane: Lane, location: string, gone: boolean): boolean {
    this.reopenLater(lane);
    const ended = this.endedWatches[lane];
    if (this.closed || ended.has(location)) return gone;
    ended.add(location);
    return true;
  }

  /**
   * Look later whether everything the system ended is open again, and open what
   * is not.
   *
   * The first look comes after a second. Each one that finds a closed watch
   * doubles the delay, up to a minute, so a network drive that comes back is
   * heard again without a build, and a backend that ends every watch costs
   * little (samchon/ttsc#3803). A look that finds everything open is the last.
   *
   * The delay starts once the last look has ended. A drive that is gone can
   * block a lookup for longer than the delay, and the next look would then be
   * due at once, again and again.
   *
   * @param lane A lane to look at besides the ones that asked already.
   * @evidence contracts/common.md#principled-implementation Only a look that finds everything open ends the attempts. One that failed says nothing about what is open, so another follows.
   * @evidence contracts/common.md#clear-and-simple-design One timer serves every lane.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No number of failures ends the attempts, and the next delay never counts from before the last look ended.
   * @evidence contracts/common.md#meaningful-documentation The prose states the delays, their reason and the last look.
   * @evidence contracts/portability.md#os-neutral-implementation The delay doubles alike for every backend and drive.
   * @evidence contracts/performance.md#efficient-algorithms The delay doubles up to a minute, so what stays closed costs one look a minute.
   * @evidence contracts/performance.md#reuse-equivalent-work Every watch that ends before the next look shares that look.
   * @evidence contracts/performance.md#bound-retention-and-release-resources At most one timer. The last look or closing releases it.
   */
  public reopenLater(lane?: Lane): void {
    if (this.closed) return;
    const reopening = (this.reopening ??= {
      delay: FIRST_REOPENING_MS,
      lanes: new Set<Lane>(),
      told: new Map<string, boolean>(),
      trying: false,
    });
    if (lane !== undefined) reopening.lanes.add(lane);
    if (reopening.trying) return;
    reopening.cancel ??= this.props.later(() => {
      reopening.cancel = undefined;
      reopening.trying = true;
      let done = false;
      try {
        // A look that failed says nothing about what is open.
        if (this.props.reopen(reopening.lanes) === false) {
          done = true;
          this.reopening = undefined;
          return;
        }
      } finally {
        if (!done && this.reopening === reopening) {
          reopening.delay = Math.min(reopening.delay * 2, LONGEST_REOPENING_MS);
          // What it asked for is opened in the next check phase. A timer started
          // there would still count from before it (`uv_now`).
          let inner: NodeJS.Immediate | undefined;
          const outer = setImmediate(() => {
            inner = setImmediate(() => {
              reopening.deferred = undefined;
              reopening.trying = false;
              if (this.reopening === reopening) this.reopenLater();
            });
          });
          reopening.deferred = () => {
            clearImmediate(outer);
            if (inner !== undefined) clearImmediate(inner);
          };
        }
      }
    }, reopening.delay);
  }

  /**
   * End the wait of a watch that told an event, so that its next end is
   * answered at once again.
   *
   * @param lane Whose watch it is.
   * @param location What it watches.
   * @evidence contracts/common.md#principled-implementation An event proves that the watch was open and heard.
   * @evidence contracts/common.md#clear-and-simple-design The lanes report the fact, and the rule stays here.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Opening alone does not end the wait, because a backend can end every watch it opens.
   * @evidence contracts/common.md#meaningful-documentation The sentence states the consequence of the event.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The location is the one the lane registered.
   * @evidence contracts/performance.md#efficient-algorithms One set deletion.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The location is released.
   */
  public heard(lane: Lane, location: string): void {
    this.endedWatches[lane].delete(location);
  }

  /**
   * Forget the ended watches a lane does not want any more.
   *
   * @param lane Whose watches are wanted.
   * @param desired The wanted watches from registration key to location.
   * @param additional Other wanted watches of the same lane.
   * @evidence contracts/common.md#principled-implementation A location nobody wants has no watch to open again.
   * @evidence contracts/common.md#clear-and-simple-design `retainWatchRetries` owns the comparison.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts What is wanted decides, and never what exists on the disk.
   * @evidence contracts/common.md#meaningful-documentation The parameters name both sets.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The locations are compared as they were registered.
   * @evidence contracts/performance.md#efficient-algorithms Nothing is visited while no watch of the lane ended.
   * @evidence contracts/performance.md#reuse-equivalent-work The lane supplies the registration it computed already.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Withdrawn locations are released.
   */
  public retain(
    lane: Lane,
    desired: ReadonlyMap<string, string>,
    additional?: ReadonlyMap<string, string>,
  ): void {
    retainWatchRetries(this.endedWatches[lane], desired, additional);
  }

  /**
   * End the wait of every watch whose location is there after a build, so that
   * its next end is answered at once again.
   *
   * Only a build does that. A listing can follow from the end of a watch, and
   * would open it again without a pause. A place that is gone was told already,
   * though the build may have read it before.
   *
   * @evidence contracts/common.md#principled-implementation The build read everything that stands, so a watch that ends after it hides a new change.
   * @evidence contracts/common.md#clear-and-simple-design One pass over all lanes follows a build.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing location keeps waiting instead of being told as a new loss.
   * @evidence contracts/common.md#meaningful-documentation The prose states why no listing does this and what a missing place keeps.
   * @evidence contracts/portability.md#os-neutral-implementation The native lookup of each location decides.
   * @evidence contracts/performance.md#efficient-algorithms One lookup per ended watch, and none while every watch stands.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The present state is asked once per build.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every location that stands is released.
   */
  public expire(): void {
    const exists = this.props.exists ?? fs.existsSync;
    for (const ended of Object.values(this.endedWatches))
      for (const location of ended)
        if (exists(location)) ended.delete(location);
  }

  /**
   * Forget everything and start no further look.
   *
   * @returns Calls the running delay off. The caller runs it with its other
   *   cleanup, so that its failure keeps nothing else open.
   * @evidence contracts/common.md#principled-implementation A look that already runs finds its attempts gone and starts no other one.
   * @evidence contracts/common.md#clear-and-simple-design The state ends here, and the caller keeps one order of cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed canceling reaches the caller instead of being swallowed.
   * @evidence contracts/common.md#meaningful-documentation The return value states who runs the canceling and why.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidence contracts/performance.md#efficient-algorithms Every lane is cleared once.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The locations and the told losses are released, and the timer with the returned call.
   */
  public close(): () => void {
    this.closed = true;
    const cancel = this.reopening?.cancel;
    const deferred = this.reopening?.deferred;
    this.reopening = undefined;
    deferred?.();
    for (const ended of Object.values(this.endedWatches)) ended.clear();
    return () => cancel?.();
  }
}

/** Whose watch it is. */
type Lane = "compiler" | "file" | "plugin" | "project-input";

/** The attempts to open what the system ended (`reopenLater`). */
type Reopening = {
  /** Calls the next look off. */
  cancel?: () => void;
  /** Cancels the deferred check-phase turn that schedules the next delay. */
  deferred?: () => void;
  /** Milliseconds until the next look. */
  delay: number;
  /** The lanes whose watches ended since the attempts began. */
  lanes: Set<Lane>;
  /**
   * The locations and errors that were told since the last refresh began, each
   * with whether it was told as a loss of what selects the execution.
   */
  told: Map<string, boolean>;
  /** Whether one is under way, or what it asked for is. */
  trying: boolean;
};

const FIRST_REOPENING_MS = 1_000;
const LONGEST_REOPENING_MS = 60_000;
