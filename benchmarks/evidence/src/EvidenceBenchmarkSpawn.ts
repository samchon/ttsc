import type { ChildProcess } from "node:child_process";
import { StartedChild } from "ttsc/internal/process";

/** Starts a process, and waits for its end without waiting for good. */
export namespace EvidenceBenchmarkSpawn {
  /** How long a process may take to end once it was told to. */
  export const GRACE_MS = 5_000;

  /**
   * Starts a process and returns it once the system accepted it.
   *
   * Without this, the first look at a process that never started would be the
   * one that fails, and the run would end before it saved its state (#3701).
   *
   * @param create Spawns the process.
   * @throws The reason of the refusal.
   */
  export async function start(
    create: () => ChildProcess,
  ): Promise<StartedChild> {
    const child: StartedChild = StartedChild.start(create);
    if (child.refused) throw (await child.exited).error;
    return child;
  }

  /** Waits for a promise, and tells whether it settled within the period. */
  export async function waitFor(
    promise: Promise<unknown>,
    timeoutMs: number,
  ): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise.then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}
