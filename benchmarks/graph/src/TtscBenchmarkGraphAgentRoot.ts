import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ProcessTree,
  StartedChild,
  attemptEach,
  probeLocalProcess,
} from "ttsc/internal/process";

import { TtscBenchmarkGraphToolCommand } from "./TtscBenchmarkGraphToolCommand.ts";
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

  private readonly limitMs: number;
  private readonly host: ITtscBenchmarkGraphAgentHost;
  /** Agents whose end is not known yet. */
  private readonly agents: Set<StartedChild> = new Set();
  /** Agents that the system refused to end with their descendants, and why. */
  private readonly refusals: Map<StartedChild, Error> = new Map();
  private readonly listeners: Map<string, () => void> = new Map();

  /**
   * Removes the leftovers of killed harnesses and creates a directory.
   *
   * @param agent Agent whose harness owns the directory.
   * @param limitMs Milliseconds that each agent may run, or zero for no limit.
   * @param host Process that owns the directory; the current one by default.
   */
  public constructor(
    agent: "claude" | "codex",
    limitMs: number,
    host: ITtscBenchmarkGraphAgentHost = TtscBenchmarkGraphAgentRoot.HOST,
  ) {
    TtscBenchmarkGraphAgentRoot.sweep(host);
    this.limitMs = limitMs;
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
   * It never blocks the loop as `spawnSync` would, so every arm and run can be
   * in flight at once.
   *
   * An agent past its limit is ended with its descendants, and its output so far
   * is the result. That a kill was refused must not cost the paid samples of the
   * other agents, so {@link close} reports it after the report was written.
   *
   * @param command Agent program.
   * @param args Arguments of the program.
   * @param options Options of the start and the input.
   * @returns The output and the exit, or the error of a refused start. An agent
   *   that still runs after its kill has neither a status nor a signal.
   */
  public async run(
    command: string,
    args: string[],
    {
      input,
      inputDelayMs = 0,
      ...options
    }: Omit<TtscBenchmarkProcess.ISpawnOptions, "timeout">,
  ): Promise<TtscBenchmarkProcess.ISpawnResult> {
    const agent: StartedChild = this.host.start(command, args, options);
    // An agent that outlives its harness can write a renewed login, so close()
    // ends the ones that are still here.
    this.agents.add(agent);
    void agent.ended.then(() => this.agents.delete(agent));

    const output = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"] as const) {
      agent[name].setEncoding("utf8");
      agent[name].on("data", (data: string) => (output[name] += data));
    }

    // Nobody speaks the instant a client opens. Claude Code spawns its stdio
    // MCP servers when the CLI starts but only opens the session when the
    // first message arrives, so the question can be held back to let the
    // servers finish booting first.
    const speak = (): void => void agent.stdin.end(input);
    let delay: NodeJS.Timeout | undefined;
    if (inputDelayMs > 0) delay = setTimeout(speak, inputDelayMs);
    else speak();

    let end: StartedChild.End | undefined = await within(
      agent.ended,
      this.limitMs,
    );
    clearTimeout(delay);
    if (end === undefined) {
      this.end(agent);
      end = await within(agent.ended, GRACE_MS);
      // The agent goes on, or something it started holds a pipe. An agent stays
      // in the set while it runs, so close() ends it once more.
      if (end === undefined) agent.abandon();
    }
    if (end?.kind === "refused") return { ...output, error: end.error };
    return {
      ...output,
      status: agent.process?.exitCode ?? null,
      signal: agent.process?.signalCode ?? null,
    };
  }

  /**
   * Ends every agent and removes the directory, the login files first.
   *
   * The removal has its turn whatever the kills did. Then every refusal is
   * thrown, also one of an agent that passed its limit.
   */
  public close(): void {
    for (const [event, listener] of this.listeners)
      this.host.off(event, listener);
    this.listeners.clear();
    for (const agent of this.agents) this.end(agent);
    this.agents.clear();
    const refusals: Error[] = [...this.refusals.values()];
    this.refusals.clear();
    attemptEach<() => void>(
      [
        ...refusals.map((refusal) => () => {
          throw refusal;
        }),
        () => removeRoot(this.path),
      ],
      (step) => step(),
    );
  }

  private end(agent: StartedChild): void {
    const refusal: Error | undefined = this.host.end(agent);
    if (refusal !== undefined) this.refusals.set(agent, refusal);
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
    // An id that refuses the signal can be a harness with more rights.
    runs: (pid) => probeLocalProcess(pid).result !== "absent",
    start: (command, args, options) => {
      // A shell would split an argument that holds a space (#4026).
      const {
        command: program,
        args: line,
        ...verbatim
      } = TtscBenchmarkGraphToolCommand.of(command, args);
      return StartedChild.start(() =>
        ProcessTree.spawn(program, line, { ...options, ...verbatim }),
      );
    },
    end: (agent) => ProcessTree.end(agent),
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
/** Wait for the end of a killed agent, in milliseconds. */
const GRACE_MS = 10_000;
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
 * Removes every target in order, then reports every refusal.
 *
 * Windows refuses to remove a program file that is still open, and that must
 * not keep a login.
 */
function remove(targets: readonly string[]): void {
  attemptEach(targets, (target) => fs.rmSync(target, REMOVAL));
}

/** Waits for an answer, but not longer than a limit. Zero is no limit. */
function within<T>(
  answer: Promise<T>,
  limitMs: number,
): Promise<T | undefined> {
  if (limitMs <= 0) return answer;
  return new Promise((resolve) => {
    const timer: NodeJS.Timeout = setTimeout(() => resolve(undefined), limitMs);
    void answer.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}
