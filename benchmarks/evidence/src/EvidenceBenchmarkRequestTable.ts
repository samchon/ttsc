/**
 * Pairs the requests of one app-server connection with their answers.
 *
 * An interrupted run ends its process only after the code that waits for an
 * answer goes on. Without a bound, an answer that never comes would keep the
 * run and its copied login forever (#3702).
 */
export class EvidenceBenchmarkRequestTable {
  private readonly waiters: Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (reason: unknown) => void;
    }
  > = new Map();
  private sequence: number = 0;
  private refusal: Error | undefined;
  private timer: NodeJS.Timeout | undefined;

  /** @param send Writes one message to the app-server. */
  public constructor(
    private readonly send: (message: Record<string, unknown>) => void,
  ) {}

  /** Sends a request and waits for its answer. */
  public request(method: string, params: unknown): Promise<unknown> {
    if (this.refusal !== undefined) return Promise.reject(this.refusal);
    const id: number = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.send({ method, id, params });
    });
  }

  /** Settles the request that a message answers, if one still waits. */
  public answer(message: Record<string, unknown>): void {
    if (typeof message.id !== "number") return;
    const waiter = this.waiters.get(message.id);
    if (waiter === undefined) return;
    this.waiters.delete(message.id);
    if ("error" in message) waiter.reject(message.error);
    else waiter.resolve(message.result);
  }

  /**
   * Refuses every later request at once and every waiting one after a grace.
   *
   * An answer under way still counts, because it can say which Goal the thread
   * holds, and a resume needs that.
   *
   * @param reason Error of the refused requests.
   * @param graceMs Time that an answer under way still has.
   */
  public interrupt(reason: Error, graceMs: number): void {
    if (this.refusal !== undefined) return;
    this.refusal = reason;
    this.timer = setTimeout(() => this.close(reason), graceMs);
  }

  /** Refuses every waiting and every later request. */
  public close(reason: Error): void {
    clearTimeout(this.timer);
    this.refusal ??= reason;
    for (const waiter of this.waiters.values()) waiter.reject(reason);
    this.waiters.clear();
  }
}
