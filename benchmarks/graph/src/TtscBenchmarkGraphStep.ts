import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";

/** Runs the steps of one graph benchmark and keeps their output in files. */
export class TtscBenchmarkGraphStep {
  private readonly program: string;

  /** @param program Name in front of every line that the operator reads. */
  public constructor(program: string) {
    this.program = program;
  }

  /** Tells the operator what happens now. */
  public say(text: string): void {
    process.stdout.write(`[${this.program}] ${text}\n`);
  }

  /** Runs one command to its end, and throws unless it succeeds. */
  public run(
    command: string,
    args: readonly string[],
    {
      label,
      logBase,
      cwd = TtscBenchmarkConstant.REPOSITORY_ROOT,
      env = {},
      input,
      discardStdout = false,
      windowsVerbatimArguments = false,
    }: TtscBenchmarkGraphStep.IOptions,
  ): void {
    this.say(label);
    const result = cp.spawnSync(command, args, {
      cwd,
      encoding: "utf8",
      // A tool that interviews the operator would otherwise read the end of its
      // input and abort.
      ...(input === undefined ? {} : { input }),
      env: { ...process.env, ...env },
      windowsHide: true,
      windowsVerbatimArguments,
      maxBuffer: 512 * 1024 * 1024,
      timeout: Number(process.env.TTSC_GRAPH_BENCH_TIMEOUT_MS ?? 1_800_000),
      ...(discardStdout ? { stdio: ["ignore", "ignore", "pipe"] } : {}),
    });
    fs.writeFileSync(`${logBase}.out.log`, result.stdout ?? "");
    fs.writeFileSync(`${logBase}.err.log`, result.stderr ?? "");
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error(
        `${label} failed (${result.status}); see ${path.relative(
          TtscBenchmarkConstant.REPOSITORY_ROOT,
          `${logBase}.err.log`,
        )}`,
      );
  }

  /** Runs one command as {@link run} does, and returns its milliseconds. */
  public time(
    command: string,
    args: readonly string[],
    options: TtscBenchmarkGraphStep.IOptions,
  ): number {
    const start: bigint = process.hrtime.bigint();
    this.run(command, args, options);
    return Number(process.hrtime.bigint() - start) / 1e6;
  }
}

export namespace TtscBenchmarkGraphStep {
  /** What one step is called, where it runs, and what it reads. */
  export interface IOptions {
    /** Name of the step in the output and in an error. */
    label: string;

    /** Path of the log files without `.out.log` and `.err.log`. */
    logBase: string;

    /** Working directory; the repository by default. */
    cwd?: string;

    /** Variables added to those of this process. */
    env?: Readonly<Record<string, string | undefined>>;

    /** Text on the standard input. */
    input?: string;

    /** Whether to drop the standard output, and to give no input. */
    discardStdout?: boolean;

    /** Whether the arguments are quoted for Windows already; no by default. */
    windowsVerbatimArguments?: boolean;
  }
}
