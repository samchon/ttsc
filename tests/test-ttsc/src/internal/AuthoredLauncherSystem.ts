import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";

import type { LauncherSystem } from "../../../../packages/ttsc/src/launcher/internal/LauncherSystem";

/**
 * An operating system that starts, signals and ends nothing, and keeps every
 * request the ttsx launcher makes of it.
 *
 * A program ends as its case tells it to. A dependency prebuild worker runs
 * until it is signalled.
 */
export class AuthoredLauncherSystem implements LauncherSystem {
  /** What the launcher did, in order: `hold`, `release`, `kill` and `exit`. */
  public readonly events: string[] = [];

  /** Requests for the program. */
  public readonly programs: AuthoredLauncherSystem.IRequest[] = [];

  /** Requests for dependency prebuild workers. */
  public readonly workers: AuthoredLauncherSystem.IRequest[] = [];

  /** Everything printed, by stream. */
  public readonly printed = { stderr: "", stdout: "" };

  /** Runs as each dependency prebuild worker when it starts. */
  public worker?: (
    request: AuthoredLauncherSystem.IRequest,
    child: AuthoredLauncherSystem.IChild,
  ) => void;

  private readonly listeners = new Map<string, () => void>();
  private readonly children = new Map<number, AuthoredLauncherSystem.IChild>();
  private readonly started = new Map<
    AuthoredLauncherSystem.IRequest,
    AuthoredLauncherSystem.IChild
  >();

  /**
   * @param program Runs as the program once it started, and returns its end.
   * @param platform The platform the launcher runs on.
   */
  public constructor(
    private readonly program: (
      request: AuthoredLauncherSystem.IRequest,
      child: AuthoredLauncherSystem.IChild,
    ) =>
      | AuthoredLauncherSystem.IEnd
      | Promise<AuthoredLauncherSystem.IEnd> = () => ({ code: 0 }),
    public readonly platform: NodeJS.Platform = process.platform,
  ) {}

  public readonly spawn = (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess => {
    const request = { command, args, options };
    const child: AuthoredLauncherSystem.IChild = Object.assign(
      new EventEmitter(),
      {
        pid: 1_000 + this.children.size,
        exitCode: null,
        signalCode: null,
        signals: [],
        unref: () => {
          child.unreferenced = true;
        },
        unreferenced: false,
        kill: (signal: NodeJS.Signals = "SIGTERM") => {
          child.signals.push(signal);
          if (worker) this.end(child, { signal });
          return true;
        },
      },
    );
    const worker = args.some(
      (value) => path.basename(value) === "runtimeDependencyPrebuild.js",
    );
    this.children.set(child.pid, child);
    this.started.set(request, child);
    (worker ? this.workers : this.programs).push(request);
    if (worker) this.worker?.(request, child);
    else
      void (async () => {
        await new Promise((resolve) => setImmediate(resolve));
        // A program that throws failed to run. Unhandled, its error would end
        // the worker of the suite instead of the case.
        let end: AuthoredLauncherSystem.IEnd;
        try {
          end = await this.program(request, child);
        } catch (error) {
          end = { error: error as Error };
        }
        this.end(child, end);
      })();
    return child as unknown as ChildProcess;
  };

  public readonly kill = (pid: number, signal: NodeJS.Signals): void => {
    if (pid === process.pid) {
      this.events.push(`kill ${signal}`);
      if (signal === "SIGKILL") throw new Error("ENOSYS");
      return;
    }
    // A negative id names the group its leader started.
    const child = this.children.get(Math.abs(pid));
    if (child === undefined) throw new Error("ESRCH");
    child.kill(signal);
  };

  public readonly hold = (
    signal: NodeJS.Signals,
    listener: () => void,
  ): (() => void) => {
    this.events.push(`hold ${signal}`);
    this.listeners.set(signal, listener);
    return () => {
      if (this.listeners.delete(signal)) this.events.push(`release ${signal}`);
    };
  };

  public readonly exit = (code: number): void => {
    this.events.push(`exit ${code}`);
  };

  public readonly print = (stream: "stderr" | "stdout", text: string): void => {
    this.printed[stream] += text;
  };

  /** The child a request started. */
  public childOf(
    request: AuthoredLauncherSystem.IRequest,
  ): AuthoredLauncherSystem.IChild {
    return this.started.get(request)!;
  }

  /** Send a termination signal to the launcher. */
  public receive(signal: NodeJS.Signals): void {
    const listener = this.listeners.get(signal);
    if (listener === undefined) throw new Error(`${signal} is not held`);
    listener();
  }

  private end(
    child: AuthoredLauncherSystem.IChild,
    end: AuthoredLauncherSystem.IEnd,
  ): void {
    if (end.error !== undefined) child.emit("error", end.error);
    child.exitCode = end.code ?? null;
    child.signalCode = end.signal ?? null;
    setImmediate(() => child.emit("close", child.exitCode, child.signalCode));
  }
}

export namespace AuthoredLauncherSystem {
  /** One start as the launcher asked for it. */
  export interface IRequest {
    args: readonly string[];
    command: string;
    options: SpawnOptions;
  }

  /** The part of a child process the launcher uses. */
  export interface IChild extends EventEmitter {
    pid: number;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    unref: () => void;
    kill: (signal?: NodeJS.Signals) => boolean;

    /** Whether it no longer holds its starter's event loop. */
    unreferenced: boolean;

    /** The signals it received. */
    signals: NodeJS.Signals[];
  }

  /** How a child ends. */
  export interface IEnd {
    code?: number;
    error?: Error;
    signal?: NodeJS.Signals;
  }
}
