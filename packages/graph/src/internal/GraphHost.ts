import type { ChildProcessWithoutNullStreams } from "node:child_process";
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
  export const NATIVE: IGraphHost = {
    get env() {
      return process.env;
    },
    platform: process.platform,
    arch: process.arch,
    viewer: path.join(__dirname, "..", "viewer"),
    spawn: (binary, args, options) =>
      GraphProcessTrace.spawn(
        binary,
        [...args],
        options,
      ) as ChildProcessWithoutNullStreams,
    spawnSync: (binary, args, options) =>
      GraphProcessTrace.spawnSync(binary, [...args], options),
    discover: resolveCapabilityPluginResolution,
    resolver: () => new CapabilityPluginResolver(),
    temporary: (projectRoot) => systemTempOutsideProject(projectRoot),
    atExit: (task) => {
      process.once("exit", () => task());
    },
    schedule: (task, milliseconds) => {
      const timer = setTimeout(task, milliseconds);
      return () => clearTimeout(timer);
    },
    get stdin() {
      return process.stdin;
    },
    get stdout() {
      return process.stdout;
    },
    write: (stream, text) => {
      process[stream].write(text);
    },
    complete: (code) => {
      process.exitCode = code;
    },
    exit: (code) => process.exit(code),
  };
}
