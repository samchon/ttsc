import type {
  SpawnSyncOptionsWithStringEncoding,
  SpawnSyncReturns,
} from "node:child_process";

/** What the commands of an experiment need from the machine. */
export interface IExperimentHost {
  /** The environment that every command inherits. */
  environment: NodeJS.ProcessEnv;

  /** Writes to one of the two output streams of the experiment. */
  print(stream: "stdout" | "stderr", text: string): void;

  /** Starts a program, waits for its end and returns what it left. */
  start(
    program: string,
    args: readonly string[],
    options: SpawnSyncOptionsWithStringEncoding,
  ): SpawnSyncReturns<string>;
}
