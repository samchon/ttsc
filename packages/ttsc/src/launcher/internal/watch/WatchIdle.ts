/** Join the operations seen by an idle barrier until the topology closes. */
export class WatchIdle {
  private announceClose!: () => void;
  private readonly closing = new Promise<void>((resolve) => {
    this.announceClose = resolve;
  });

  /** Wait for this turn's operations or release the caller on shutdown. */
  public async wait(work: readonly (Promise<void> | undefined)[]): Promise<void> {
    await Promise.race([this.closing, Promise.all(work)]);
  }

  /** Stop waiting for work that may never receive a response. */
  public close(): void {
    this.announceClose();
  }
}
