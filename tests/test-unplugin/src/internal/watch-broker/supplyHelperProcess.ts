import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/**
 * Supply the processes a watch helper starts, and record each request. A case
 * plays the process through its streams and events, so none runs.
 */
export function supplyHelperProcess(
  /** Whether a process has the pipes its options ask for. */
  pipes: boolean = true,
): {
  /** The processes started, in order. */
  children: (EventEmitter & {
    kills: number;
    stdin: PassThrough;
    stdout: PassThrough;
  })[];
  /** Every start as it was requested. */
  requests: { command: string; args: string[]; options: SpawnOptions }[];
  spawn: (
    command: string,
    args: string[],
    options: SpawnOptions,
  ) => ChildProcess;
} {
  const children: ReturnType<typeof supplyHelperProcess>["children"] = [];
  const requests: ReturnType<typeof supplyHelperProcess>["requests"] = [];
  return {
    children,
    requests,
    spawn: (command, args, options) => {
      requests.push({ command, args, options });
      const child = Object.assign(new EventEmitter(), {
        kills: 0,
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        ref: () => undefined,
        unref: () => undefined,
        kill: () => {
          child.kills += 1;
          return true;
        },
      });
      children.push(child);
      return (pipes
        ? child
        : Object.assign(child, {
            stdin: null,
            stdout: null,
          })) as unknown as ChildProcess;
    },
  };
}
