/**
 * Join current watch operations without retaining past idle callers (#3117).
 *
 * Racing every turn against a single shutdown promise keeps a reaction for
 * each completed turn until close. Instead, each pending operation owns one
 * answer that shutdown can release.
 *
 * @evidence contracts/common.md#principled-implementation Each turn waits for its own operations until completion, failure or shutdown.
 * @evidence contracts/common.md#clear-and-simple-design One map records the answer and release function for each pending operation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Actual promise settlement determines readiness without a timer.
 * @evidence contracts/common.md#meaningful-documentation The lifetime of a close reaction explains the per-operation ownership.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Only JavaScript promises and maps are involved.
 * @evidence contracts/performance.md#efficient-algorithms Wait visits the supplied operations once. Shutdown visits the distinct pending operations once.
 * @evidence contracts/performance.md#reuse-equivalent-work Overlapping waits join by promise identity within one topology.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The map releases each entry on settlement and clears at shutdown. Hosts own the underlying operations and may never answer.
 */
export class WatchIdle {
  private closed = false;
  private readonly active = new Map<
    Promise<void>,
    { ready: Promise<void>; release(): void }
  >();

  /**
   * Wait for this turn's operations or release the caller on shutdown.
   *
   * @evidence contracts/common.md#principled-implementation Each present operation must settle before success while the topology stays open.
   * @evidence contracts/common.md#clear-and-simple-design The caller supplies a snapshot. The next turn checks the scheduling flags again.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed operation rejects its callers with the original error.
   * @evidence contracts/common.md#meaningful-documentation The summary specifies what can end the wait.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The supplied promises own any filesystem work.
   * @evidence contracts/performance.md#efficient-algorithms Each supplied operation costs one lookup. Empty turns create no aggregate promise.
   * @evidence contracts/performance.md#reuse-equivalent-work One subscription per pending operation carries the answer for all callers.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Completion and rejection both remove the entry. Close can release an unanswered operation.
   */
  public async wait(
    work: readonly (Promise<void> | undefined)[],
  ): Promise<void> {
    if (this.closed) return;
    const answers: Promise<void>[] = [];
    for (const operation of work) {
      if (operation === undefined) continue;
      let entry = this.active.get(operation);
      if (entry === undefined) {
        let release!: () => void;
        const ready = new Promise<void>((resolve, reject) => {
          release = resolve;
          void operation.then(resolve, reject);
        }).finally(() => {
          this.active.delete(operation);
        });
        entry = { ready, release };
        this.active.set(operation, entry);
      }
      answers.push(entry.ready);
    }
    if (answers.length === 1) return answers[0];
    if (answers.length > 1) await Promise.all(answers);
  }

  /**
   * Stop waiting for work that may never receive a response.
   *
   * @evidence contracts/common.md#principled-implementation A closed topology needs no further observations from the host.
   * @evidence contracts/common.md#clear-and-simple-design Close disables admission and then releases each answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No success is attributed to a host. Only the local wait ends.
   * @evidence contracts/common.md#meaningful-documentation The summary explains why close releases unanswered waits.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Releasing a local promise requires no platform operation.
   * @evidence contracts/performance.md#efficient-algorithms Close visits only distinct outstanding operations.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated close finds an empty map.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Clearing the map releases all recorded operations even if the host never answers.
   */
  public close(): void {
    this.closed = true;
    for (const entry of this.active.values()) entry.release();
    this.active.clear();
  }
}
