import type cp from "node:child_process";
import type { StartedChild } from "ttsc/internal/process";

/** What an agent root asks of the process and system that own it. */
export interface ITtscBenchmarkGraphAgentHost {
  /** Absolute directory that holds the roots of every harness. */
  directory: string;

  /** Id of the process that owns new roots. */
  pid: number;

  /** Calls the listener at the next process event or signal of that name. */
  once(event: string, listener: () => void): void;

  /** Withdraws a listener that {@link once} registered. */
  off(event: string, listener: () => void): void;

  /** Ends the process with a code, which raises its `exit` event. */
  exit(code: number): void;

  /** Tells whether a process with this id runs. */
  runs(pid: number): boolean;

  /**
   * Starts an agent in a form that {@link end} can end with its descendants.
   *
   * `PATH` resolves the command, and every argument arrives as it is.
   */
  start(
    command: string,
    args: readonly string[],
    options: cp.SpawnOptions,
  ): StartedChild;

  /**
   * Ends an agent and its descendants without waiting for their end.
   *
   * @returns Why the system refused, or undefined.
   */
  end(agent: StartedChild): Error | undefined;
}
