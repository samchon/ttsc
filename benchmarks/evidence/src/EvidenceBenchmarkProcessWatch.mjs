/**
 * Decides when a benchmark process and its copied login must end.
 *
 * The runner releases the login itself. This watch covers a runner that ended
 * before it could, for example after an interrupt (#3667). It is plain
 * JavaScript because the monitor that runs it outlives the runner and starts
 * without a loader.
 */
export class EvidenceBenchmarkProcessWatch {
  #copies;
  #host;
  #targetEnded = false;

  constructor(copies, host) {
    this.#copies = copies;
    this.#host = host;
  }

  check() {
    // The system can give the id of an ended process to another one.
    this.#targetEnded ||= !this.#host.targetRuns();
    if (this.#host.ownerRuns())
      return this.#targetEnded && !this.#copies.some(this.#host.exists);
    if (!this.#targetEnded) this.#host.endTarget();
    for (const copy of this.#copies) this.#host.remove(copy);
    return true;
  }
}
