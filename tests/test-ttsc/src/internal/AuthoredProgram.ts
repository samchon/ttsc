import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import type { AuthoredLauncherSystem } from "./AuthoredLauncherSystem";

/**
 * Runs the program the ttsx launcher asked for in a thread of this process.
 *
 * Node loads the entry of a thread as it loads the entry of a process: as the
 * main module, after the preloads, by the hooks they installed. So the program
 * meets the whole ttsx runtime without another process. A program states what
 * it sees by the global `report(value)`.
 */
export namespace AuthoredProgram {
  /** What a program did, from its start to its end. */
  export interface IResult {
    /** Its exit status. */
    code: number;

    /** Compiler commands its runtime sent, in order. */
    commands: string[][];

    /** Every value it reported, in order. */
    reports: unknown[];

    /** The error that ended it, if one did. */
    error?: Error;
  }

  /**
   * @param root The project whose compiler answers the runtime.
   * @param request The launcher's request.
   * @param nodeOptions What the user's own `NODE_OPTIONS` holds.
   * @param resolveAsksNoHook Whether `require.resolve` answers without the
   *   loader hooks, as it does in some Node releases.
   */
  export async function run(
    root: string,
    { args, options }: AuthoredLauncherSystem.IRequest,
    nodeOptions: string = "",
    resolveAsksNoHook: boolean = false,
  ): Promise<IResult> {
    const flags: string[] = [];
    let entry = 0;
    for (; args[entry]!.startsWith("-"); entry++) {
      flags.push(args[entry]!);
      if (args[entry] === "-r") flags.push(args[++entry]!);
    }
    const result: IResult = { code: 0, commands: [], reports: [] };
    const worker = new Worker(args[entry]!, {
      argv: args.slice(entry + 1),
      // Unlike a process, a thread takes an undefined value as text.
      env: {
        ...Object.fromEntries(
          Object.entries(options.env ?? {}).filter(
            ([, value]) => value !== undefined,
          ),
        ),
        NODE_OPTIONS: nodeOptions,
      },
      execArgv: [...PRELOADS.flatMap((file) => ["--require", file]), ...flags],
      workerData: { resolveAsksNoHook, ttsxProgram: root },
    });
    worker.on(
      "message",
      (message: { command?: string[]; report?: unknown }) => {
        if (message.command !== undefined)
          result.commands.push(message.command);
        else result.reports.push(message.report);
      },
    );
    worker.on("error", (error) => {
      result.error = error as Error;
    });
    result.code = await new Promise<number>((resolve) =>
      worker.once("exit", resolve),
    );
    return result;
  }

  const PRELOADS = [
    "../../../../config/register-unit-loader.mjs",
    "./runtime-program-preload.ts",
  ].map((file) => path.resolve(fileURLToPath(new URL(file, import.meta.url))));
}
