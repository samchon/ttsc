import type { ChildProcess, SpawnOptions } from "node:child_process";

/**
 * Start the process of a resident host.
 *
 * Every client of a resident host takes this function. The real one is `spawn`
 * of Node, run by `HostProcessStart` for one host at a time. It is the whole
 * edge between a client and the system, so what a client asks for and how it
 * reacts to each end of a host are proven without starting one.
 *
 * @param binary The executable.
 * @param args Its complete arguments.
 * @param options Working directory, environment and stdio.
 * @returns The child, whose error tells a refused start (`HostProcessChild`).
 * @evidence contracts/common.md#principled-implementation The signature is the start operation of Node itself, so a supplied function receives the exact request the system would.
 * @evidence contracts/common.md#clear-and-simple-design One function type names the edge; every client owns its own protocol above it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The type gives a client no way to tell a supplied function from the real one.
 * @evidence contracts/common.md#meaningful-documentation The prose states who takes it, the real one and why it is a parameter.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation A signature starts nothing; the client builds the request for its platform.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A signature chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A signature computes nothing to reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The client that starts a child owns its end.
 */
export type StartHostProcess = (
  binary: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;
