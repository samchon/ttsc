import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ITtscBenchmarkGraphAgentHost } from "./structures/ITtscBenchmarkGraphAgentHost.ts";
import type { TtscBenchmarkProcess } from "./structures/TtscBenchmarkProcess.ts";

/**
 * Owns the temporary directory, the agent homes and the agents of one harness.
 *
 * An agent home holds a copy of the operator's login. The trace directory stays
 * after the run, so a home never goes there. The copies end with the harness on
 * every way out that it can see: a normal end, an error, and a signal. A killed
 * harness sees nothing, so its process id stands in the directory name, and
 * {@link sweep} removes the directory of a harness that no longer runs (#3667).
 */
export class TtscBenchmarkGraphAgentRoot {
  /** Absolute path of the directory that this harness owns. */
  public readonly path: string;

  private readonly host: ITtscBenchmarkGraphAgentHost;
  private readonly agents: Set<number> = new Set();
  private readonly listeners: Map<string, () => void> = new Map();

  /**
   * Removes the leftovers of killed harnesses and creates a directory.
   *
   * @param agent Agent whose harness owns the directory.
   * @param host Process that owns the directory; the current one by default.
   */
  public constructor(
    agent: "claude" | "codex",
    host: ITtscBenchmarkGraphAgentHost = TtscBenchmarkGraphAgentRoot.HOST,
  ) {
    TtscBenchmarkGraphAgentRoot.sweep(host);
    this.host = host;
    this.path = fs.mkdtempSync(
      path.join(host.directory, `ttsc-benchmark-${agent}-${host.pid}-`),
    );
    this.listen("exit", () => this.close());
    // A signal that nobody handles ends Node without an exit event.
    for (const [signal, code] of SIGNALS)
      this.listen(signal, () => host.exit(128 + code));
  }

  /** Creates an empty agent home, replacing an earlier one of that name. */
  public createHome(name: string): string {
    const home: string = path.join(this.path, HOMES, name);
    remove([...credentialsOf(home), home]);
    fs.mkdirSync(home, { recursive: true });
    return home;
  }

  /**
   * Copies one login file into a home.
   *
   * @param home Directory that {@link createHome} returned.
   * @param source Directory that holds the operator's file.
   * @param file Path of the file below both directories.
   */
  public copyCredential(
    home: string,
    source: string,
    file: TtscBenchmarkGraphAgentRoot.Credential,
  ): void {
    const target: string = path.join(home, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, file), target);
  }

  /**
   * Removes the home of an agent that ended, its login files first.
   *
   * A file that is still open must not cost a paid sample. {@link close} removes
   * every home again and reports what it cannot remove.
   */
  public removeHome(home: string): void {
    try {
      remove([...credentialsOf(home), home]);
    } catch {
      // Reported by close().
    }
  }

  /**
   * Runs an agent to its end and captures its output.
   *
   * It never blocks the loop as `spawnSync` would, so every arm and run can be in
   * flight at once.
   *
   * @param command Agent program.
   * @param args Arguments of the program.
   * @param options Options of the start, the input and the limits.
   */
  public run(
    command: string,
    args: string[],
    {
      input,
      inputDelayMs = 0,
      timeout,
      ...options
    }: TtscBenchmarkProcess.ISpawnOptions,
  ): Promise<TtscBenchmarkProcess.ISpawnResult> {
    return new Promise<TtscBenchmarkProcess.ISpawnResult>((resolve) => {
      // The harness ends an agent with its descendants, which takes a process
      // group of its own on POSIX.
      const child = cp.spawn(command, args, {
        ...options,
        detached: process.platform !== "win32",
      });
      this.track(child, timeout);
      let stdout = "";
      let stderr = "";
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdout?.on("data", (data: string) => (stdout += data));
      child.stderr?.on("data", (data: string) => (stderr += data));
      child.on("error", (error) => resolve({ error, stdout, stderr }));
      child.on("close", (status, signal) =>
        resolve({ stdout, stderr, status, signal }),
      );
      // Nobody speaks the instant a client opens. Claude Code spawns its stdio
      // MCP servers when the CLI starts but only opens the session when the
      // first message arrives, so the question can be held back to let the
      // servers finish booting first.
      const writeInput = () => {
        if (!child.stdin || child.stdin.destroyed || !child.stdin.writable)
          return;
        if (input) child.stdin.write(input);
        child.stdin.end();
      };
      if (input && inputDelayMs > 0) setTimeout(writeInput, inputDelayMs);
      else writeInput();
    });
  }

  /**
   * Ends an agent with its descendants when the harness ends.
   *
   * An agent that outlives its harness can write a renewed login. The agent
   * must lead its own process group on POSIX, so spawn it with `detached`.
   *
   * @param agent Agent process that was just started.
   * @param timeoutMs Limit in milliseconds after which the agent is ended, or
   *   zero for no limit.
   */
  public track(
    agent: {
      readonly pid?: number | undefined;
      once(event: "close", listener: () => void): unknown;
    },
    timeoutMs: number = 0,
  ): void {
    const pid: number | undefined = agent.pid;
    if (pid === undefined) return;
    this.agents.add(pid);
    const timer: NodeJS.Timeout | undefined =
      timeoutMs > 0
        ? setTimeout(() => this.host.end(pid), timeoutMs)
        : undefined;
    agent.once("close", () => {
      clearTimeout(timer);
      this.agents.delete(pid);
    });
  }

  /** Ends every agent and removes the directory, the login files first. */
  public close(): void {
    for (const [event, listener] of this.listeners)
      this.host.off(event, listener);
    this.listeners.clear();
    for (const pid of this.agents) this.host.end(pid);
    this.agents.clear();
    removeRoot(this.path);
  }

  private listen(event: string, listener: () => void): void {
    this.listeners.set(event, listener);
    this.host.once(event, listener);
  }
}

export namespace TtscBenchmarkGraphAgentRoot {
  /** Login file of an agent, as a path below its home. */
  export type Credential = (typeof CREDENTIALS)[number];

  /** The current process and the system's temporary directory. */
  export const HOST: ITtscBenchmarkGraphAgentHost = {
    directory: os.tmpdir(),
    pid: process.pid,
    once: (event, listener) => void process.once(event as "exit", listener),
    off: (event, listener) => void process.off(event as "exit", listener),
    exit: (code) => process.exit(code),
    runs: (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM names a process that this one may not signal.
        return (error as NodeJS.ErrnoException).code !== "ESRCH";
      }
    },
    end: (pid) => {
      if (process.platform === "win32") {
        cp.spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        return;
      }
      try {
        process.kill(-pid, "SIGKILL");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    },
  };

  /**
   * Removes the directory of every harness that no longer runs.
   *
   * A harness calls it when it starts. A runner calls it when a harness ended,
   * because a runner's timeout can kill the harness.
   *
   * Another user's directory stays, and so does one whose process id a new
   * process holds. A later sweep removes the second kind.
   *
   * @param host Process that sweeps; the current one by default.
   */
  export function sweep(host: ITtscBenchmarkGraphAgentHost = HOST): void {
    for (const name of fs.readdirSync(host.directory)) {
      const owner: string | undefined = ROOT.exec(name)?.[1];
      if (owner === undefined || host.runs(Number(owner))) continue;
      const root: string = path.join(host.directory, name);
      const status: fs.Stats | undefined = fs.lstatSync(root, {
        throwIfNoEntry: false,
      });
      if (status === undefined || status.isDirectory() === false) continue;
      if (process.getuid !== undefined && status.uid !== process.getuid())
        continue;
      try {
        removeRoot(root);
      } catch (error) {
        // An open program file must not stop a new run. Say what is left.
        console.warn(
          `[graph] could not remove ${root} of an ended harness: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}

const CREDENTIALS = [
  "auth.json",
  ".claude.json",
  ".claude/.credentials.json",
] as const;
const HOMES = "homes";
const REMOVAL: fs.RmOptions = { force: true, maxRetries: 3, recursive: true };
const ROOT = /^ttsc-benchmark-(?:claude|codex)-(\d+)-[A-Za-z0-9]{6}$/;
const SIGNALS: ReadonlyArray<readonly [string, number]> = (
  ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const
).map((signal) => [signal, os.constants.signals[signal] ?? 0]);

/** Removes a directory of a harness, every login file first. */
function removeRoot(root: string): void {
  const homes: string = path.join(root, HOMES);
  remove([
    ...(fs.existsSync(homes) ? fs.readdirSync(homes) : []).flatMap((name) =>
      credentialsOf(path.join(homes, name)),
    ),
    root,
  ]);
}

function credentialsOf(home: string): string[] {
  return CREDENTIALS.map((file) => path.join(home, file));
}

/**
 * Removes every target in order, then reports the first refusal.
 *
 * Windows refuses to remove a program file that is still open, and that must
 * not keep a login.
 */
function remove(targets: readonly string[]): void {
  const refusals: unknown[] = [];
  for (const target of targets)
    try {
      fs.rmSync(target, REMOVAL);
    } catch (error) {
      refusals.push(error);
    }
  if (refusals.length !== 0) throw refusals[0];
}
