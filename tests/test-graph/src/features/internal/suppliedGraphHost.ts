import type {
  ChildProcessWithoutNullStreams,
  SpawnOptions,
  SpawnSyncOptions,
} from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { PassThrough, Writable } from "node:stream";
import type { ITtscCapabilityPlugin } from "ttsc";

import type { IGraphHost } from "../../../../../packages/graph/src/internal/IGraphHost";

/** One program the host was asked to start or run. */
export interface ISuppliedProgram {
  binary: string;
  args: readonly string[];
  options: SpawnOptions & SpawnSyncOptions;
}

/** What a program run to its end is supplied to do. */
export interface ISuppliedAnswer {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
}

/**
 * A started program as Node presents it. The test decides when it reads, prints
 * and ends; nothing here answers by itself.
 */
export class SuppliedChild extends EventEmitter {
  public readonly pid = 7;
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public readonly stdin: Writable;
  public readonly kills: (NodeJS.Signals | undefined)[] = [];
  public exitCode: number | null = null;
  public signalCode: NodeJS.Signals | null = null;
  public unreferenced = false;

  /** Every complete write to its standard input. */
  public readonly written: string[] = [];

  /** Whether its standard input reached the end. */
  public ended = false;

  /** Called with each write, once it was recorded. */
  public onWrite: (text: string) => void = () => undefined;

  /** Called when its standard input ended. */
  public onEnd: () => void = () => undefined;

  /** @param reads Whether the program ever reads its standard input. */
  public constructor(reads: boolean = true) {
    super();
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, done) => {
        this.written.push(chunk.toString("utf8"));
        if (reads) done();
        this.onWrite(chunk.toString("utf8"));
      },
      final: (done) => {
        this.ended = true;
        done();
        this.onEnd();
      },
    });
  }

  public kill(signal?: NodeJS.Signals): boolean {
    this.kills.push(signal);
    return true;
  }

  public unref(): void {
    this.unreferenced = true;
  }

  /** The process ended; its streams may still be held by a descendant. */
  public exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }

  /** The process ended and every stream of it closed. */
  public close(
    code: number | null,
    signal: NodeJS.Signals | null = null,
  ): void {
    if (this.exitCode === null && this.signalCode === null)
      this.exit(code, signal);
    this.stdout.end();
    this.stderr.end();
    this.emit("close", code, signal);
  }
}

/**
 * A graph host whose machine is decided by the test: it records every request
 * and gives the supplied answers, on a clock the test moves.
 */
export function suppliedGraphHost(supplied: {
  temporary: string;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  viewer?: string;
  spawn?: (program: ISuppliedProgram) => SuppliedChild;
  run?: (program: ISuppliedProgram) => ISuppliedAnswer;
  plugins?: () => readonly ITtscCapabilityPlugin[];
  /** Work a resident discovery waits for, such as a plugin's cold build. */
  building?: (signal: AbortSignal | undefined) => Promise<void>;
  /** Whether a proof the resolver gave still stands; none does by default. */
  current?: () => boolean;
  /** Work the release of a proof waits for. */
  releasing?: () => Promise<void>;
  /** Work the resolver's close waits for. */
  closing?: () => Promise<void>;
}) {
  const started: ISuppliedProgram[] = [];
  const ran: ISuppliedProgram[] = [];
  const written = { stdout: "", stderr: "" };
  const statuses: number[] = [];
  const exits: number[] = [];
  const tasks = new Set<{ due: number; task: () => void }>();
  /** The projects a temporary directory was asked for. */
  const placed: string[] = [];
  /** The tasks left for the end of the process. */
  const leaving: (() => void)[] = [];
  const released = { proofs: 0, resolvers: 0 };
  let now = 0;
  const plugins = () => supplied.plugins?.() ?? [];
  const host: IGraphHost = {
    env: supplied.env ?? {},
    platform: supplied.platform ?? "win32",
    arch: supplied.arch ?? "x64",
    viewer: supplied.viewer ?? supplied.temporary,
    temporary: (projectRoot) => {
      placed.push(projectRoot);
      return supplied.temporary;
    },
    spawn: (binary, args, options) => {
      const program = { binary, args, options };
      started.push(program);
      const child = supplied.spawn?.(program);
      if (child === undefined) throw new Error(`not supplied: ${binary}`);
      return child as unknown as ChildProcessWithoutNullStreams;
    },
    spawnSync: (binary, args, options) => {
      const program = { binary, args, options };
      ran.push(program);
      const answer = supplied.run?.(program) ?? {
        error: new Error(`not supplied: ${binary}`),
      };
      const stdio = Array.isArray(options.stdio) ? options.stdio : [];
      if (typeof stdio[1] === "number")
        fs.writeSync(stdio[1], answer.stdout ?? "");
      if (typeof stdio[2] === "number")
        fs.writeSync(stdio[2], answer.stderr ?? "");
      return {
        error: answer.error,
        status:
          answer.status === undefined && answer.error === undefined
            ? 0
            : (answer.status ?? null),
        stdout: answer.stdout ?? "",
      };
    },
    discover: () => ({
      status: "resolved",
      plugins: plugins(),
      isCurrent: () => true,
    }),
    // Discovery is asked again by every request, so the supplied set can move.
    resolver: () => ({
      resolve: async (_options, request) => {
        await supplied.building?.(request?.signal);
        return {
          status: "resolved",
          plugins: plugins(),
          isCurrent: async () => supplied.current?.() ?? false,
          release: async () => {
            released.proofs++;
            await supplied.releasing?.();
          },
        };
      },
      runCommand: async (command, args, options) => {
        const answer = host.spawnSync(command, args, options ?? {});
        return {
          pid: 1,
          output: [],
          stdout: answer.stdout,
          stderr: "",
          status: answer.status,
          signal: null,
          error: answer.error,
        };
      },
      close: async () => {
        released.resolvers++;
        await supplied.closing?.();
      },
    }),
    atExit: (task) => {
      leaving.push(task);
    },
    schedule: (task, milliseconds) => {
      const entry = { due: now + milliseconds, task };
      tasks.add(entry);
      return () => tasks.delete(entry);
    },
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    write: (stream, text) => {
      written[stream] += text;
    },
    complete: (code) => {
      statuses.push(code);
    },
    exit: (code) => {
      exits.push(code);
    },
  };
  return {
    host,
    started,
    ran,
    written,
    statuses,
    exits,
    released,
    placed,
    leaving,
    /** The times, from now, at which a task is due. */
    due: () => [...tasks].map((entry) => entry.due - now),
    /** Move the clock and run what became due, in order. */
    elapse: (milliseconds: number) => {
      now += milliseconds;
      for (const entry of [...tasks].sort((a, b) => a.due - b.due))
        if (entry.due <= now && tasks.delete(entry)) entry.task();
    },
  };
}

/** Let every callback and stream event that is ready run. */
export async function settle(turns: number = 4): Promise<void> {
  for (let turn = 0; turn < turns; turn++)
    await new Promise<void>((resolve) => setImmediate(resolve));
}
