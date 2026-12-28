import { spawn } from "node:child_process";
import path from "node:path";
import { ProcessTree, type StartedChild } from "ttsc/internal/process";

import { EvidenceBenchmarkSpawn } from "./EvidenceBenchmarkSpawn";
import { EvidenceBenchmarkToolchain } from "./EvidenceBenchmarkToolchain";
import type { ITtscEvidenceBenchmarkReviewCommand } from "./structures/ITtscEvidenceBenchmarkReviewLedger";

/** Runs one backend command of a review, and ends it when its time has come. */
export namespace EvidenceBenchmarkReviewProcess {
  type Command = ITtscEvidenceBenchmarkReviewCommand["command"];

  /**
   * Why the runner ended a command: the run ended first, the command wrote or
   * took too much, or the watcher had told its result.
   */
  export type Stop = "aborted" | "output" | "time" | "watched";

  /** How a command ended, and what it wrote. */
  export interface IResult {
    /** The exit code, or null after a signal or an end that nobody saw. */
    exitCode: number | null;

    /** The signal that ended the command. */
    signal: NodeJS.Signals | null;

    /** Why the runner ended the command, or undefined if it ended by itself. */
    stopped: Stop | undefined;

    /** What the watcher found, for the command that has one. */
    watch: "clean" | "errors" | undefined;

    stdout: Buffer;
    stderr: Buffer;
  }

  /** What the namespace asks of the operating system. */
  export interface IHost {
    /** Starts a command in the backend package of a workspace. */
    start(cwd: string, command: Command): Promise<StartedChild>;

    /** Ends a command and all it started, or tells why the system refused. */
    end(child: StartedChild): Error | undefined;
  }

  /**
   * Runs a command to its end.
   *
   * The output closes only after every process that holds it is gone. One that
   * left the tree can hold it for good, so the wait has a limit once the command
   * was ended (#3948).
   *
   * @param props.onStarted Saves the process id. The command is ended if it
   *   fails, and its error is thrown.
   * @param props.signal Ends the command together with the run.
   * @throws The reason of a refused start.
   */
  export async function run(props: {
    cwd: string;
    command: Command;
    onStarted: (processId: number) => void | Promise<void>;
    signal?: AbortSignal;
    host?: IHost;
  }): Promise<IResult> {
    const host: IHost = props.host ?? HOST;
    const child: StartedChild = await host.start(props.cwd, props.command);
    const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    // The agent reads the output of the command, and these lines with it.
    const note = (text: string): void =>
      void output.stderr.push(Buffer.from(`\n${text}\n`, "utf8"));

    let stopped: Stop | undefined;
    let resolveStopped!: () => void;
    const stopping = new Promise<void>((resolve) => {
      resolveStopped = resolve;
    });
    const stop = (reason: Stop): void => {
      if (stopped !== undefined) return;
      stopped = reason;
      const refusal: Error | undefined = host.end(child);
      if (refusal !== undefined) note(refusal.message);
      resolveStopped();
    };

    let bytes = 0;
    let recent = "";
    let watch: IResult["watch"];
    for (const name of ["stdout", "stderr"] as const)
      child[name].on("data", (chunk: Buffer | string) => {
        const value: Buffer = Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(chunk, "utf8");
        output[name].push(value);
        bytes += value.length;
        if (props.command === "check-watch" && stopped === undefined) {
          recent = `${recent}${value.toString("utf8")}`.slice(-65_536);
          const errors: string | undefined = [
            ...recent.matchAll(WATCH_REPORT),
          ].at(-1)?.[1];
          if (errors !== undefined) {
            watch = errors === "0" ? "clean" : "errors";
            stop("watched");
          }
        }
        if (bytes > OUTPUT_LIMIT) stop("output");
      });

    const abort = (): void => stop("aborted");
    props.signal?.addEventListener("abort", abort, { once: true });
    if (props.signal?.aborted === true) abort();
    const timer: NodeJS.Timeout = setTimeout(
      () => stop("time"),
      props.command === "build-sdk" ? 10 * 60_000 : 5 * 60_000,
    );
    let failure: { error: unknown } | undefined;
    const saved: Promise<void> = (async () =>
      props.onStarted(child.pid!))().catch((error: unknown) => {
      failure = { error };
      abort();
    });
    try {
      const closed: boolean = await Promise.race([
        child.ended.then(() => true),
        stopping.then(() =>
          EvidenceBenchmarkSpawn.waitFor(
            child.ended,
            EvidenceBenchmarkSpawn.GRACE_MS,
          ),
        ),
      ]);
      if (!closed) {
        note(
          "The command was ended, but it or a process it started still holds its output.",
        );
        child.abandon();
      }
      await saved;
      if (failure !== undefined) throw failure.error;
      return {
        exitCode: child.process?.exitCode ?? null,
        signal: child.process?.signalCode ?? null,
        stopped,
        watch,
        stdout: Buffer.concat(output.stdout),
        stderr: Buffer.concat(output.stderr),
      };
    } finally {
      clearTimeout(timer);
      props.signal?.removeEventListener("abort", abort);
    }
  }

  /** Bytes that a command may write to both outputs together. */
  const OUTPUT_LIMIT: number = 4 * 1024 * 1024;

  /** The report of one pass of a TypeScript watcher, with its errors. */
  const WATCH_REPORT =
    /^(?:\d{1,2}:\d{2}:\d{2}(?:\s+[AP]M)?\s+-\s+)?Found\s+(0|[1-9][0-9]*)\s+errors?\.\s+Watching for file changes\.\r?$/gimu;

  /** The script of the backend package that each command runs. */
  const SCRIPTS: Record<Command, string> = {
    "build-main": "build:main",
    "build-prisma": "build:prisma",
    "build-sdk": "build:sdk",
    "build-test": "build:test",
    "check-watch": "check:watch",
    format: "format",
    lint: "lint",
    schema: "schema",
    test: "test",
  };

  /** This process and pnpm. */
  const HOST: IHost = {
    start: (cwd, command) => {
      const invocation = EvidenceBenchmarkToolchain.pnpmInvocation([
        "run",
        SCRIPTS[command],
      ]);
      return EvidenceBenchmarkSpawn.start(() =>
        spawn(invocation.binary, invocation.args, {
          cwd: path.join(cwd, "packages", "backend"),
          env: process.env,
          detached: process.platform !== "win32",
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }),
      );
    },
    end: (child) => ProcessTree.end(child),
  };
}
