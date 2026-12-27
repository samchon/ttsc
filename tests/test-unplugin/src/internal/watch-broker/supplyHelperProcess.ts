import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

/**
 * Supply the processes a watch helper starts, and record each request. A case
 * plays the process through its streams and events, so none runs.
 */
export function supplyHelperProcess(
  /**
   * Whether a process has the pipes its options ask for. `refused` is what
   * `spawn` returns when the system has no file descriptor left: a child
   * without an id or streams, which reports `EMFILE` in a later turn.
   */
  pipes: boolean | "refused" = true,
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
        pid: 1,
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
      if (pipes === "refused") {
        process.nextTick(() =>
          child.emit(
            "error",
            Object.assign(new Error("spawn EMFILE"), { code: "EMFILE" }),
          ),
        );
        return Object.assign(child, {
          pid: undefined,
          stdin: undefined,
          stdout: undefined,
        }) as unknown as ChildProcess;
      }
      return (pipes
        ? child
        : Object.assign(child, {
            stdin: null,
            stdout: null,
          })) as unknown as ChildProcess;
    },
  };
}
