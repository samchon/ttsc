import type { ChildProcess } from "node:child_process";

/** Turns a process start that the system refuses into an ordinary error. */
export namespace EvidenceBenchmarkSpawn {
  /**
   * Starts a process and returns it once the system accepted it.
   *
   * Node.js reports a refusal through an `error` event, and an event without a
   * listener ends the whole runner before it can save its state (#3701). The
   * listener therefore exists before anything else looks at the process.
   *
   * @param create Spawns the process.
   * @throws The reason of the refusal.
   */
  export async function start<T extends Pick<ChildProcess, "once" | "pid">>(
    create: () => T,
  ): Promise<T> {
    const child: T = create();
    if (child.pid === undefined)
      throw await new Promise<Error>((resolve) => child.once("error", resolve));
    return child;
  }
}
