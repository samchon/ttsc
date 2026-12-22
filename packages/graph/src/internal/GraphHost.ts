import type {
  ChildProcessWithoutNullStreams,
  spawn,
  spawnSync,
} from "node:child_process";
import path from "node:path";
import {
  CapabilityPluginResolver,
  resolveCapabilityPluginResolution,
} from "ttsc";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";

import { GraphProcessTrace } from "./GraphProcessTrace";
import type { IGraphHost } from "./IGraphHost";

/**
 * The host of an ordinary run: this process and its operating system.
 *
 * It only forwards. Every decision about a request or an answer belongs to the
 * owner that asks, where a supplied host can reach it.
 *
 * @internal
 */
export namespace GraphHost {
  /** The process a host stands for, and how it starts another one. */
  export interface IEdge {
    process: Pick<
      NodeJS.Process,
      | "env"
      | "platform"
      | "arch"
      | "stdin"
      | "stdout"
      | "stderr"
      | "exitCode"
      | "once"
      | "exit"
    >;
    spawn: typeof spawn;
    spawnSync: typeof spawnSync;
  }

  /** The host that forwards to an edge. */
  export const over = (edge: IEdge): IGraphHost => ({
    get env() {
      return edge.process.env;
    },
    platform: edge.process.platform,
    arch: edge.process.arch,
    viewer: path.join(__dirname, "..", "viewer"),
    spawn: (binary, args, options) =>
      edge.spawn(binary, [...args], options) as ChildProcessWithoutNullStreams,
    spawnSync: (binary, args, options) =>
      edge.spawnSync(binary, [...args], options),
    discover: resolveCapabilityPluginResolution,
    resolver: () => new CapabilityPluginResolver(),
    temporary: (projectRoot) => systemTempOutsideProject(projectRoot),
    atExit: (task) => {
      edge.process.once("exit", () => task());
    },
    schedule: (task, milliseconds) => {
      const timer = setTimeout(task, milliseconds);
      return () => clearTimeout(timer);
    },
    get stdin() {
      return edge.process.stdin;
    },
    get stdout() {
      return edge.process.stdout;
    },
    write: (stream, text) => {
      edge.process[stream].write(text);
    },
    complete: (code) => {
      edge.process.exitCode = code;
    },
    exit: (code) => edge.process.exit(code),
  });

  export const NATIVE: IGraphHost = over({
    process,
    spawn: GraphProcessTrace.spawn,
    spawnSync: GraphProcessTrace.spawnSync,
  });
}
