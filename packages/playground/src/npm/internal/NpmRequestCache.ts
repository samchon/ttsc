/**
 * Registry requests that one install has started and not yet consumed.
 *
 * The solver reads one package at a time, because each package decides what the
 * next one means. The bytes it will need do not depend on that order, so it
 * starts the requests of later packages early and collects each result when it
 * arrives there.
 *
 * @evidence contracts/common.md#principled-implementation A key joins an early request with its later reader, and one abort signal reaches every request the install owns.
 * @evidence contracts/common.md#clear-and-simple-design The class holds unread results only; what to request ahead and how to read it stay with the solver.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed early request fails its reader in queue order, never the install that has not reached it.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains why bytes may be fetched out of order while decisions may not.
 */
export class NpmRequestCache {
  private readonly controller = new AbortController();
  private readonly unread = new Map<string, Promise<unknown>>();
  private readonly unlink: () => void;

  public constructor(signal: AbortSignal | undefined) {
    const abort = (): void => this.controller.abort(signal?.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    this.unlink = () => signal?.removeEventListener("abort", abort);
  }

  /**
   * Start a request, or join the one that already runs under this key.
   *
   * @evidence contracts/common.md#principled-implementation Equal keys share one promise until its reader takes it.
   * @evidence contracts/common.md#clear-and-simple-design The caller supplies the request and receives its promise.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the unhandled-rejection report of an unread result is silenced; its reader still sees the failure.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the joining rule and the inline comment gives the reason for the empty handler.
   */
  public start<T>(
    key: string,
    request: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const known = this.unread.get(key) as Promise<T> | undefined;
    if (known !== undefined) return known;
    const started = request(this.controller.signal);
    // The solver can stop before it reads this result.
    started.catch(() => undefined);
    this.unread.set(key, started);
    return started;
  }

  /**
   * Take the result of a key, starting the request when nothing did.
   *
   * The cache forgets a taken result, so a tarball lives no longer than its
   * reader and a repeated question asks the registry again.
   *
   * @evidence contracts/common.md#principled-implementation Reading transfers ownership of the bytes to the solver.
   * @evidence contracts/common.md#clear-and-simple-design The solver reads every package this way, whether or not it was requested early.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A result is never served twice from an earlier state of the queue.
   * @evidence contracts/common.md#meaningful-documentation Native prose states why a taken result is forgotten.
   */
  public take<T>(
    key: string,
    request: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const result = this.start(key, request);
    this.unread.delete(key);
    return result;
  }

  /**
   * Cancel whatever is still running and release unread results.
   *
   * @evidence contracts/common.md#principled-implementation An install that returned or failed no longer needs its early requests.
   * @evidence contracts/common.md#clear-and-simple-design One call ends the listener, the requests and the retained bytes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Requests receive a real abort instead of running on without a reader.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the effect on running and finished requests.
   */
  public close(): void {
    this.unlink();
    this.unread.clear();
    this.controller.abort(
      new DOMException("The dependency install ended.", "AbortError"),
    );
  }
}
