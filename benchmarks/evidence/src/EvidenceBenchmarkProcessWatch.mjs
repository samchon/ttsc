/**
 * Decides when a benchmark process and its copied login must end.
 *
 * The runner releases the login itself. This watch covers a runner that ended
 * before it could, for example after an interrupt (#3667). It is plain
 * JavaScript because the monitor that runs it outlives the runner and starts
 * without a loader.
 *
 * Nobody hears the watch any more once the runner ended. So a refused end or
 * removal is tried again at the next look, for a limited number of looks
 * (#3904).
 */
export class EvidenceBenchmarkProcessWatch {
  static LOOKS = 60;

  static runs({ result, errorCode }) {
    return result !== "absent" && errorCode !== "EPERM";
  }

  #copies;
  #host;
  #looks = 0;
  #targetEnded = false;

  constructor(copies, host) {
    this.#copies = copies;
    this.#host = host;
  }

  check() {
    // The system can give the id of an ended process to another one.
    this.#targetEnded ||= !this.#host.targetRuns();
    if (this.#looks === 0 && this.#host.ownerRuns())
      return this.#targetEnded && !this.#copies.some(this.#host.exists);
    if (!this.#targetEnded) this.#host.endTarget();
    let left = false;
    for (const copy of this.#copies)
      try {
        this.#host.remove(copy);
      } catch {
        left = true;
      }
    // A target that still runs could write the login again.
    return (
      (this.#targetEnded && !left) ||
      ++this.#looks === EvidenceBenchmarkProcessWatch.LOOKS
    );
  }
}
