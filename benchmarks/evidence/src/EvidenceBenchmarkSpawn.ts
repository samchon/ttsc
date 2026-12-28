import type { ChildProcess } from "node:child_process";
import { StartedChild } from "ttsc/internal/process";

/** Turns a process start that the system refuses into an ordinary error. */
export namespace EvidenceBenchmarkSpawn {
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
}
