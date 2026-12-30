import type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";
import os from "node:os";
import path from "node:path";

import type { IExperimentHost } from "./IExperimentHost.ts";
import { experimentHost } from "./experimentHost.ts";

/**
 * Runs the commands of an experiment that installs the packed packages.
 *
 * The log is the only result of such a run. So a failed command always leaves
 * both of its streams there in full, and the error that it throws names the
 * reason alone: `console.error` cuts each text of an error after 10,000
 * characters, and the reason stands at the end of a long build.
 *
 * The experiments load this file with the type stripping of Node, which knows
 * no `namespace` and no parameter property.
 */
export class ExperimentCommands {
  /** What a command may write to a stream before it is ended, in bytes. */
  private static readonly OUTPUT_LIMIT = 64 * 1024 * 1024;

  private readonly environment: Readonly<Record<string, string>>;
  private readonly host: IExperimentHost;

  /** `environment` is added to the one that each line of the shell inherits. */
  public constructor(
    environment: Readonly<Record<string, string>> = {},
    host: IExperimentHost = experimentHost,
  ) {
    this.environment = environment;
    this.host = host;
  }

  /**
   * Runs a line of the shell and throws when it fails.
   *
   * `echo` prints its output at the end, `inherit` while it runs, and `quiet`
   * only when it fails.
   */
  public run(
    line: string,
    cwd: string,
    output: "echo" | "inherit" | "quiet" = "echo",
  ): { stdout: string } {
    const inherited = this.host.environment;
    const result = this.start(line, line, [], output, {
      cwd,
      env: {
        ...inherited,
        npm_config_cache:
          inherited.npm_config_cache ||
          path.join(os.tmpdir(), "ttsc-npm-cache"),
        ...this.environment,
      },
      shell: true,
    });
    ExperimentCommands.assertSucceeded(line, result);
    return { stdout: result.stdout ?? "" };
  }

  /** Starts a program without a shell and throws when it fails. */
  public execute(
    program: string,
    args: readonly string[],
    cwd: string,
    label: string,
  ): SpawnSyncReturns<string> {
    const result = this.observe(program, args, cwd, label);
    ExperimentCommands.assertSucceeded(label, result);
    return result;
  }

  /**
   * Starts a program without a shell and returns also what a failure left.
   *
   * It throws only for a program that did not start or did not end by itself.
   */
  public observe(
    program: string,
    args: readonly string[],
    cwd: string,
    label: string,
    environment: Readonly<Record<string, string>> = {},
  ): SpawnSyncReturns<string> {
    const result = this.start(label, program, args, "echo", {
      cwd,
      env: { ...this.host.environment, ...environment },
      windowsHide: true,
    });
    if (result.error !== undefined)
      ExperimentCommands.assertSucceeded(label, result);
    return result;
  }

  /** Writes one line of the experiment itself to the log. */
  public report(line: string): void {
    this.host.print("stdout", `${line}\n`);
  }

  private start(
    label: string,
    program: string,
    args: readonly string[],
    output: "echo" | "inherit" | "quiet",
    options: SpawnSyncOptions,
  ): SpawnSyncReturns<string> {
    this.report(`$ ${label}`);
    const started = Date.now();
    const result = this.host.start(program, args, {
      ...options,
      encoding: "utf8",
      maxBuffer: ExperimentCommands.OUTPUT_LIMIT,
      stdio: output === "inherit" ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    if (output !== "quiet" || !ExperimentCommands.succeeded(result))
      for (const stream of ["stdout", "stderr"] as const)
        if (result[stream]) this.host.print(stream, result[stream]);
    this.report(
      `$ ${label} finished in ${ExperimentCommands.duration(Date.now() - started)}`,
    );
    return result;
  }

  private static succeeded(result: SpawnSyncReturns<string>): boolean {
    return result.error === undefined && result.status === 0;
  }

  private static assertSucceeded(
    label: string,
    result: SpawnSyncReturns<string>,
  ): void {
    if (ExperimentCommands.succeeded(result)) return;
    const reason =
      result.error?.message ??
      (result.signal === null
        ? `status ${result.status}`
        : `signal ${result.signal}`);
    throw new Error(`${label} failed: ${reason}`);
  }

  private static duration(milliseconds: number): string {
    return milliseconds < 1000
      ? `${milliseconds}ms`
      : `${(milliseconds / 1000).toFixed(1)}s`;
  }
}
