import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import { TtscBenchmarkGraphToolCommand } from "./TtscBenchmarkGraphToolCommand.ts";
import type { ITtscBenchmarkGraphAgentPlan } from "./structures/ITtscBenchmarkGraphAgentPlan.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";
import type { TtscBenchmarkProcess } from "./structures/TtscBenchmarkProcess.ts";

/** MCP server that the graph arm of an agent mounts for each tool. */
export namespace TtscBenchmarkGraphToolServer {
  /** Which server to make, and for whom. */
  export interface IProps {
    /** Tool of the graph arm. */
    tool: ITtscBenchmarkGraphAgentPlan.Tool;

    /** Agent that asks the server. */
    harness: ITtscBenchmarkGraphWebsiteAgentCell.Harness;

    /** Absolute path of the measured checkout. */
    directory: string;

    /** Tsconfig of the measured program, relative to the checkout. */
    tsconfig: string;

    /** Options of the operator, which can name the programs of the tools. */
    options: TtscBenchmarkGraphToolCommand.Options;

    /** Launcher of `@ttsc/graph`; the built one of this repository by default. */
    launcher?: string;

    /**
     * Builds the native program that `@ttsc/graph` starts, and returns its
     * path. No other tool needs it.
     */
    build(): string;
  }

  /**
   * Makes the command of the server.
   *
   * The server of `@ttsc/graph` compiles the project after the agent has started
   * it, so that time belongs to the measured run.
   */
  export function of(
    props: IProps,
    host: TtscBenchmarkGraphToolCommand.Host = process,
  ): TtscBenchmarkProcess.IMcpServer {
    const { directory, options } = props;
    switch (props.tool) {
      case "codegraph": {
        const [command, args] = TtscBenchmarkGraphToolCommand.codegraph(
          ["serve", "--mcp", "--path", directory],
          host,
        );
        return { command, args, env: { CODEGRAPH_NO_DAEMON: "1" } };
      }
      case "codebase-memory": {
        const cache: string | undefined = options["cbm-cache-dir"];
        return {
          command: TtscBenchmarkGraphToolCommand.codebaseMemoryBinary(
            options,
            host,
          ),
          args: [],
          env: {
            ...(cache === undefined ? {} : { CBM_CACHE_DIR: cache }),
            CBM_LOG_LEVEL: "warn",
          },
        };
      }
      case "serena": {
        const [command, args] = TtscBenchmarkGraphToolCommand.serenaServer(
          options,
          props.harness,
          directory,
          host,
        );
        return { command, args };
      }
      case "ttsc-graph": {
        const launcher: string = props.launcher ?? LAUNCHER;
        if (!fs.existsSync(launcher))
          throw new Error(
            `@ttsc/graph launcher not built: ${launcher}\n` +
              "Run `pnpm -C packages/graph build` (or a full workspace build) first.",
          );
        return {
          command: process.execPath,
          args: [launcher, "--cwd", directory, "--tsconfig", props.tsconfig],
          env: { TTSC_GRAPH_BINARY: props.build() },
        };
      }
    }
  }

  const LAUNCHER: string = path.join(
    TtscBenchmarkConstant.REPOSITORY_ROOT,
    "packages",
    "graph",
    "lib",
    "bin.js",
  );
}
