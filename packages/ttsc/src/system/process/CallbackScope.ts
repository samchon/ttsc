/**
 * What one owner has started to run later, with one receiver for its failures.
 *
 * Nothing above a timer, an event or a later turn catches what is thrown there.
 * Node ends the process for it, or the owner stays silent afterwards. An owner
 * that starts all of them here learns of each failure once, with its place, and
 * decides itself how to go on.
 *
 * After `close` no callback runs, and what fails then is dropped. If the
 * receiver itself throws, nobody is left to tell: the error leaves the callback
 * and Node ends the process with it. Inside `run` it goes to the caller.
 *
 * @evidence contracts/common.md#principled-implementation Every way to run later goes through one guarded call, so no throw and no rejection leaves a callback unless the receiver throws.
 * @evidence contracts/common.md#clear-and-simple-design One method per way that the owners use. The scope holds what is pending, and recovery stays with the receiver.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No failure is hidden before `close`. An error of the receiver is not told to it again.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a callback needs a receiver, what `close` ends and where an error of the receiver goes.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Timers, emitters and promises of Node behave the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms Each start and each end costs one set operation, and `close` visits what is still pending.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every callback is an effect of its own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources An entry lives until it ran, was withdrawn or the scope closed. The number of pending ones has no bound here.
 */
export class CallbackScope {
  private readonly entries = new Set<() => void>();
  private ended = false;
  /** The last error the receiver threw, on its way out of the callbacks. */
  private escaping: { reason: unknown } | undefined;
  /** Emitters whose `error` events go on being heard without an effect. */
  private readonly silenced = new WeakSet<CallbackScope.Emitter>();

  /**
   * Nothing runs before the first call of a method.
   *
   * @param failed Takes each failure once, with the place that the caller
   *   named. A thrown value that is no `Error` is the cause of the one it
   *   gets.
   * @param clock Starts what runs later. The default reads the globals at each
   *   start.
   */
  public constructor(
    private readonly failed: (error: Error, place: string) => void,
    private readonly clock: CallbackScope.Clock = SYSTEM,
  ) {}

  /** Whether `close` was called. */
  public get closed(): boolean {
    return this.ended;
  }

  /**
   * Run in the next check phase of the event loop, as `setImmediate` does. It
   * keeps the process alive until then.
   *
   * @returns Withdraws the callback. It does nothing after the run.
   * @evidence contracts/common.md#principled-implementation The clock's own turn decides when, and the entry decides whether.
   * @evidence contracts/common.md#clear-and-simple-design It is apart from `microtask`, because owners depend on either order.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A withdrawn callback is cancelled at the clock as well.
   * @evidence contracts/common.md#meaningful-documentation The prose states the phase and what holds the process.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The event loop has the same phases on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One entry and one immediate.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Joining several requests is a decision of the owner.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The run, the withdrawal or `close` releases the entry.
   */
  public soon(place: string, run: () => void): () => void {
    return this.once(place, run, (due) => this.clock.soon(due));
  }

  /**
   * Run when the present call stack has ended, before any other event.
   *
   * @returns Withdraws the callback. It does nothing after the run.
   * @evidence contracts/common.md#principled-implementation A microtask cannot be cancelled, so the entry alone decides whether the callback still runs.
   * @evidence contracts/common.md#clear-and-simple-design It has the form of `soon`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The callback never moves to another phase.
   * @evidence contracts/common.md#meaningful-documentation The prose states the moment.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Microtasks belong to the language.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One entry and one microtask.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Joining several requests is a decision of the owner.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The entry leaves at the end of the call stack at the latest.
   */
  public microtask(place: string, run: () => void): () => void {
    return this.once(place, run, (due) => {
      this.clock.microtask(due);
      return () => undefined;
    });
  }

  /**
   * Run once after a delay.
   *
   * @param milliseconds At most 2^31 - 1, as every timer of Node.
   * @param keep Whether the timer keeps the process alive; not by default.
   * @returns Withdraws the callback. It does nothing after the run.
   * @evidence contracts/common.md#principled-implementation One timer runs once, and its entry is released before the callback starts.
   * @evidence contracts/common.md#clear-and-simple-design The caller states only the delay and whether the process waits for it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing reads a clock again to guess whether the time is over.
   * @evidence contracts/common.md#meaningful-documentation The parameters state the unit, the range and the default.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Timers of Node behave the same on every system.
   * @evidence contracts/performance.md#efficient-algorithms One timer and no polling.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every delay is its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The run, the withdrawal or `close` releases the timer.
   */
  public later(
    place: string,
    run: () => void,
    milliseconds: number,
    keep: boolean = false,
  ): () => void {
    return this.once(place, run, (due) =>
      this.clock.later(due, milliseconds, keep),
    );
  }

  /**
   * Run again and again with a pause. A failed round does not end the rounds.
   *
   * @param milliseconds At most 2^31 - 1, as every timer of Node.
   * @param keep Whether the timer keeps the process alive; not by default.
   * @returns Ends the rounds.
   * @evidence contracts/common.md#principled-implementation The entry stays until it is withdrawn, and each round is guarded by itself.
   * @evidence contracts/common.md#clear-and-simple-design It has the form of `later`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure is told in every round that fails. The receiver decides whether to end them.
   * @evidence contracts/common.md#meaningful-documentation The prose states what a failure does to the rounds.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Timers of Node behave the same on every system.
   * @evidence contracts/performance.md#efficient-algorithms One timer serves every round.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every round is an effect of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The withdrawal or `close` releases the timer.
   */
  public every(
    place: string,
    run: () => void,
    milliseconds: number,
    keep: boolean = false,
  ): () => void {
    return this.enter((pending) =>
      this.clock.every(
        () => {
          if (pending()) this.call(place, run);
        },
        milliseconds,
        keep,
      ),
    );
  }

  /**
   * Hear an event of a child, a stream, a watcher, a worker or a port.
   *
   * Node ends the process for an `error` that nobody hears, and an emitter can
   * tell one after its owner has left it. A listener without an effect
   * therefore stays for that event.
   *
   * @returns Stops hearing the event.
   * @evidence contracts/common.md#principled-implementation The silent listener is added before the other one leaves, so no moment is without one. An emitter goes on with a copy of its listeners after one was removed, so the entry is asked at each event.
   * @evidence contracts/common.md#clear-and-simple-design The emitter needs only the two methods that every source of events has.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Errors are dropped only for an owner that no longer listens.
   * @evidence contracts/common.md#meaningful-documentation The prose states why a listener for errors stays.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Emitters of Node behave the same on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One listener per call.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every listener has an effect of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The withdrawal or `close` removes the listener. An emitter keeps at most one silent one per scope, which holds nothing.
   */
  public listen(
    place: string,
    emitter: CallbackScope.Emitter,
    event: string,
    run: (...values: any[]) => void,
  ): () => void {
    if (this.ended) {
      this.silence(emitter, event);
      return () => undefined;
    }
    return this.enter((pending) => {
      const listener = (...values: unknown[]): void => {
        if (pending()) this.call(place, () => run(...values));
      };
      emitter.on(event, listener);
      return () => {
        this.silence(emitter, event);
        emitter.removeListener(event, listener);
      };
    });
  }

  /**
   * Tell what a promise rejects with. Pass the last one of a chain, so that a
   * throw of its handlers is told as well.
   *
   * @evidence contracts/common.md#principled-implementation One handler on the given promise takes its rejection, whenever it comes.
   * @evidence contracts/common.md#clear-and-simple-design The owner keeps the promise and its value.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A rejection is dropped only after `close`, as every other failure.
   * @evidence contracts/common.md#meaningful-documentation The prose states which promise of a chain to pass.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Promises belong to the language.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One handler per promise.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The work belongs to the caller.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The promise holds the scope until it settles. The scope holds no promise.
   */
  public follow(place: string, work: Promise<unknown>): void {
    // A throw of the receiver rejects this chain, which nobody handles.
    void work.catch((reason: unknown) => this.tell(reason, place));
  }

  /**
   * Decide something now that a callback from elsewhere asks for.
   *
   * A promise that `decide` returns belongs to the caller, who can `follow` it.
   *
   * @returns What it decided, or undefined after a failure or `close`.
   * @evidence contracts/common.md#principled-implementation A throw ends at the innermost call and is told there, so an outer one never tells it again.
   * @evidence contracts/common.md#clear-and-simple-design The place is an argument, since one owner decides in many places.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Undefined claims no result. The receiver has the failure.
   * @evidence contracts/common.md#meaningful-documentation The prose states whose a returned promise is and what undefined means.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies the work.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One guarded call.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The work belongs to the caller.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the call.
   */
  public run<T>(place: string, decide: () => T): T | undefined {
    if (this.ended) return undefined;
    try {
      return decide();
    } catch (reason) {
      this.tell(reason, place);
      return undefined;
    }
  }

  /**
   * Withdraw everything that is pending. A second call does nothing.
   *
   * @evidence contracts/common.md#principled-implementation The scope counts as closed before the first withdrawal, so nothing can start meanwhile.
   * @evidence contracts/common.md#clear-and-simple-design One call ends what the owner started.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Timers and listeners are released, not only ignored.
   * @evidence contracts/common.md#meaningful-documentation The summary states the effect, and the class what is dropped afterwards.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidence contracts/performance.md#efficient-algorithms One visit per pending entry.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Closing happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every timer and listener is released except the silent one for errors.
   */
  public close(): void {
    this.ended = true;
    for (const withdraw of this.entries) withdraw();
  }

  /** Start something that runs at most once. */
  private once(
    place: string,
    run: () => void,
    start: (due: () => void) => () => void,
  ): () => void {
    const withdraw = this.enter((pending) =>
      start(() => {
        if (!pending()) return;
        this.entries.delete(withdraw);
        this.call(place, run);
      }),
    );
    return withdraw;
  }

  /**
   * Hold what `start` began until it is withdrawn.
   *
   * @param start Gets the question whether the entry still stands, and returns
   *   how to cancel. It must not call back before it returned.
   */
  private enter(start: (pending: () => boolean) => () => void): () => void {
    if (this.ended) return () => undefined;
    const withdraw = (): void => {
      if (this.entries.delete(withdraw)) cancel();
    };
    const cancel = start(() => this.entries.has(withdraw));
    this.entries.add(withdraw);
    return withdraw;
  }

  /** Run a callback whose result nobody takes, also when it is a promise. */
  private call(place: string, run: () => unknown): void {
    const result = this.run(place, run);
    if (result instanceof Promise) this.follow(place, result);
  }

  private tell(reason: unknown, place: string): void {
    // The receiver threw this in an inner call, so it is not asked again.
    if (this.escaping !== undefined && this.escaping.reason === reason)
      throw reason;
    if (this.ended) return;
    try {
      this.failed(
        reason instanceof Error
          ? reason
          : new Error(String(reason), { cause: reason }),
        place,
      );
    } catch (thrown) {
      this.escaping = { reason: thrown };
      throw thrown;
    }
  }

  private silence(emitter: CallbackScope.Emitter, event: string): void {
    if (event !== "error" || this.silenced.has(emitter)) return;
    this.silenced.add(emitter);
    emitter.on(event, ignore);
  }
}

export namespace CallbackScope {
  /**
   * Starts what runs later. Each function but `microtask` returns its cancel.
   *
   * @evidence contracts/common.md#principled-implementation The four members are the ways in which Node runs something later without an event.
   * @evidence contracts/common.md#clear-and-simple-design A cancel is a function, so no owner handles the timers of a certain clock.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation The members state the phase, the unit and what keeps the process alive.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The scope calls the cancels.
   */
  export interface Clock {
    /**
     * In the next check phase.
     *
     * @evidence contracts/common.md#principled-implementation The check phase comes after the pipes of a turn were read, which a delay of zero does not promise.
     * @evidence contracts/common.md#clear-and-simple-design The result cancels this one callback.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment names the phase, and the interface what is returned.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The scope calls the cancel.
     */
    soon(run: () => void): () => void;

    /**
     * After the present call stack.
     *
     * @evidence contracts/common.md#principled-implementation Nothing from outside can come between the call and a microtask.
     * @evidence contracts/common.md#clear-and-simple-design It has no cancel, because the language has none. The scope drops the callback itself.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states the moment.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A microtask ends with the present turn.
     */
    microtask(run: () => void): void;

    /**
     * Once after a delay. Without `keep` the process does not wait for it.
     *
     * @evidence contracts/common.md#principled-implementation Only the owner knows whether its callback is worth a longer life of the process, so it says so.
     * @evidence contracts/common.md#clear-and-simple-design The result cancels this one timer.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The unit is in the name, and the comment states what `keep` does.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The scope calls the cancel.
     */
    later(run: () => void, milliseconds: number, keep: boolean): () => void;

    /**
     * Repeatedly with a pause. Without `keep` the process does not wait.
     *
     * @evidence contracts/common.md#principled-implementation Only the owner knows whether its callback is worth a longer life of the process, so it says so.
     * @evidence contracts/common.md#clear-and-simple-design The parameters are those of `later`, and one cancel ends the repetition.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The unit is in the name, and the comment states what `keep` does.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The scope calls the cancel.
     */
    every(run: () => void, milliseconds: number, keep: boolean): () => void;
  }

  /**
   * A source of events, such as an `EventEmitter` or a message port.
   *
   * @evidence contracts/common.md#principled-implementation Hearing and leaving an event need these two methods alone.
   * @evidence contracts/common.md#clear-and-simple-design The listener takes any values, because each event has its own.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation The summary names the kinds of sources.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The scope removes its listeners.
   */
  export interface Emitter {
    /**
     * Call `listener` at every `event`, until it is removed.
     *
     * @evidence contracts/common.md#principled-implementation Emitters and message ports of Node both have this method.
     * @evidence contracts/common.md#clear-and-simple-design The result is unknown, because the kinds of sources return different things.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states how long the listener hears.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The scope removes the listener.
     */
    on(event: string, listener: (...values: any[]) => void): unknown;

    /**
     * Take back one listener that `on` was given.
     *
     * @evidence contracts/common.md#principled-implementation The same function names the listener, so no other one leaves.
     * @evidence contracts/common.md#clear-and-simple-design The parameters are those of `on`.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states which listener leaves.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The scope decides when a listener leaves.
     */
    removeListener(
      event: string,
      listener: (...values: any[]) => void,
    ): unknown;
  }
}

/** The timers of Node, read from the globals when one starts. */
const SYSTEM: CallbackScope.Clock = {
  soon: (run) => {
    const immediate = setImmediate(run);
    return () => clearImmediate(immediate);
  },
  microtask: (run) => queueMicrotask(run),
  later: (run, milliseconds, keep) => {
    const timer = setTimeout(run, milliseconds);
    if (!keep) timer.unref();
    return () => clearTimeout(timer);
  },
  every: (run, milliseconds, keep) => {
    const timer = setInterval(run, milliseconds);
    if (!keep) timer.unref();
    return () => clearInterval(timer);
  },
};

function ignore(): void {
  // Heard only so that Node does not end the process.
}
