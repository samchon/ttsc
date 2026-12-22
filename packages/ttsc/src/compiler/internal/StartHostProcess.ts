import type { ChildProcess, SpawnOptions } from "node:child_process";

/**
 * Start the process of a resident host.
 *
 * Every client of a resident host takes this function, `spawn` of Node by
 * default. It is the whole edge between a client and the system, so what a
 * client asks for and how it reacts to each end of a host are proven without
 * starting one.
 *
 * @param binary The executable.
 * @param args Its complete arguments.
 * @param options Working directory, environment and stdio.
 * @returns The started child, with a pipe for each requested stream.
 */
export type StartHostProcess = (
  binary: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;
