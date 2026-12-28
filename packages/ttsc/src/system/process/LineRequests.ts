/**
 * The open requests of a host that answers in the order it was asked.
 *
 * A reply names no request, so its place alone says whose it is. A cancelled
 * request therefore keeps its place until its reply came. After {@link retire}
 * no reply belongs to anybody, and every open and later request is rejected.
 *
 * @evidence contracts/common.md#principled-implementation A place leaves the queue only by its own reply or by the end of all, so no reply can move to another request.
 * @evidence contracts/common.md#clear-and-simple-design It holds places alone. Lines, their meaning and the child belong to others.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is resolved without a reply.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a cancelled request keeps its place and what the end does.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Queues and promises belong to the language.
 * @evidence contracts/performance.md#efficient-algorithms A cursor walks the queue, which is cut when half of it is used up. So a request costs constant work on average.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every request is one of its own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A reply releases its request, and the settlement removes the listener of its signal. The number of open requests has no limit here.
 */
export class LineRequests<Request, Reply> {
  private readonly places: (Place<Request, Reply> | undefined)[] = [];
  private head = 0;
  private refusal: Error | undefined;

  /** The first reason given to {@link retire}, or undefined before. */
  public get failure(): Error | undefined {
    return this.refusal;
  }

  /** The request whose reply comes next. */
  public get current(): Request | undefined {
    return this.places[this.head]?.request;
  }

  /** How many replies are owed. */
  public get size(): number {
    return this.places.length - this.head;
  }

  /**
   * Take the next place.
   *
   * @param request What the owner needs to read the reply.
   * @param cancel How the caller can leave early. Its request is rejected first
   *   and `cancelled` runs after it, so that an owner can retire the others
   *   with another reason.
   * @returns The reply, or the reason why none came.
   * @evidence contracts/common.md#principled-implementation A signal that is aborted already takes no place, because its request was never sent.
   * @evidence contracts/common.md#clear-and-simple-design The promise is the caller's whole view of its place.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A cancelled request does not give its place to the next one.
   * @evidence contracts/common.md#meaningful-documentation The order of the two steps of a cancellation is stated with its reason.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Signals of this kind belong to the language runtime.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One place and at most one listener.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every request is one of its own.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The settlement removes the listener from the signal.
   */
  public add(request: Request, cancel?: LineRequests.Cancel): Promise<Reply> {
    if (this.refusal !== undefined) return Promise.reject(this.refusal);
    if (cancel?.signal.aborted) return Promise.reject(cancel.reason());
    return new Promise((resolve, reject) => {
      const place: Place<Request, Reply> = {
        request,
        settle: (outcome) => {
          place.settle = undefined;
          cancel?.signal.removeEventListener("abort", leave);
          if (outcome instanceof Error) reject(outcome);
          else resolve(outcome);
        },
      };
      const leave = (): void => {
        place.settle?.(cancel!.reason());
        cancel!.cancelled();
      };
      cancel?.signal.addEventListener("abort", leave, { once: true });
      this.places.push(place);
    });
  }

  /**
   * Give the next reply to the request it belongs to. An error rejects that
   * request alone.
   *
   * @returns Whether a reply was owed. False means the host said something that
   *   nobody asked for.
   * @evidence contracts/common.md#principled-implementation The place leaves the queue before its request is settled, so a caller that asks again at once finds a consistent queue.
   * @evidence contracts/common.md#clear-and-simple-design Replies and errors take one way.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A reply without a request is told to the owner and not dropped silently.
   * @evidence contracts/common.md#meaningful-documentation The meaning of the result is stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidence contracts/performance.md#efficient-algorithms Cutting the queue when half of it is used up moves each place at most once on average.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A reply is given once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The place is released at once.
   */
  public answer(reply: Reply | Error): boolean {
    const place = this.places[this.head];
    if (place === undefined) return false;
    this.places[this.head++] = undefined;
    if (this.head * 2 >= this.places.length) {
      this.places.splice(0, this.head);
      this.head = 0;
    }
    place.settle?.(reply);
    return true;
  }

  /**
   * Reject every open request and every later one.
   *
   * @returns Whether this call ended the queue. A later one changes nothing.
   * @evidence contracts/common.md#principled-implementation The reason is kept before the first rejection, so a caller that asks again at once is refused.
   * @evidence contracts/common.md#clear-and-simple-design The first reason stays, since the later ones are its consequences.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every open request learns the reason.
   * @evidence contracts/common.md#meaningful-documentation The result is stated.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Nothing depends on the platform.
   * @evidence contracts/performance.md#efficient-algorithms One visit per open request.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The queue ends once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The queue is emptied, and only the reason stays.
   */
  public retire(error: Error): boolean {
    if (this.refusal !== undefined) return false;
    this.refusal = error;
    this.head = 0;
    for (const place of this.places.splice(0)) place?.settle?.(error);
    return true;
  }
}

export namespace LineRequests {
  /**
   * How the caller of one request can leave early.
   *
   * @evidence contracts/common.md#principled-implementation The signal decides when, and the owner decides what the caller and the others are told.
   * @evidence contracts/common.md#clear-and-simple-design The three members are given together or not at all.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts A type runs nothing.
   * @evidence contracts/common.md#meaningful-documentation Each member states its part.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A type runs nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type runs nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The queue removes its listener.
   */
  export interface Cancel {
    signal: AbortSignal;

    /**
     * What the caller of the cancelled request is told.
     *
     * @evidence contracts/common.md#principled-implementation It is asked at the cancellation, so it can take the reason from the signal.
     * @evidence contracts/common.md#clear-and-simple-design One error for one caller.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states who gets the error.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the error.
     */
    reason: () => Error;

    /**
     * Runs after it was told, when its request had taken a place.
     *
     * @evidence contracts/common.md#principled-implementation The host still works on the request, so the owner decides here whether the host goes on.
     * @evidence contracts/common.md#clear-and-simple-design It gets nothing, because the owner knows the request that it added.
     * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The member declares a signature only.
     * @evidence contracts/common.md#meaningful-documentation The comment states the moment and the condition.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The queue releases it with its request.
     */
    cancelled: () => void;
  }
}

interface Place<Request, Reply> {
  request: Request;

  /** Undefined when the caller was answered or has left. */
  settle?: (outcome: Reply | Error) => void;
}
