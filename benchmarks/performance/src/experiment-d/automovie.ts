import { execFileSync, fork, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseInstallation } from "../TtscBenchmarkPerformanceReleaseInstallation.ts";
import type { ITtscBenchmarkPerformanceRelease } from "../structures/ITtscBenchmarkPerformanceRelease.ts";

// Temporary, not for merging. Takes the edits of the automovie lane apart
// (samchon/ttsc#2903). Modes: phases, cpu, calls, profile, rest, files.

type Variant = ITtscBenchmarkPerformanceRelease.Variant;

interface ILine {
  at: number;
  text: string;
}

interface IEdit {
  name: string;
  file: string;
  addition: string;
}

const installation = new TtscBenchmarkPerformanceReleaseInstallation();
const VARIANTS = TtscBenchmarkPerformanceReleaseInstallation.VARIANTS;

const say = (text: string): void => void process.stdout.write(`${text}\n`);

const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

const quarter = (values: readonly number[], part: number): number =>
  [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * part)]!;

const round = (index: number): IEdit[] => [
  {
    name: "entry",
    file: "src/index.ts",
    addition: `\nexport const probe${index} = "probe-${index}";\n`,
  },
  {
    name: "type",
    file: "src/schema/IAutoMovieHumanIdentitySchema.ts",
    addition: `\nexport type Probe${index} = ${index};\n`,
  },
  {
    name: "error",
    file: "src/index.ts",
    addition: `\nexport const probe${index}: number = "probe";\n`,
  },
  { name: "repaired", file: "src/index.ts", addition: "" },
];

class Session {
  public readonly lines: ILine[] = [];
  public readonly started: number = performance.now();
  public readonly child: ChildProcess;
  private readonly directory: string;
  private readonly originals: Map<string, string> = new Map();
  private readonly settled: Set<string> = new Set();
  private ended: boolean = false;
  private asked: number = 0;

  public constructor(
    variant: Variant,
    env: NodeJS.ProcessEnv,
    options: string[] = [],
  ) {
    this.directory = installation.project(variant, "automovie");
    this.child = fork(
      installation.file(variant, "ttsc", "lib/launcher/ttsc.js"),
      ["--watch", "--preserveWatchOutput", "--noEmit", "-p", "tsconfig.json"],
      {
        cwd: this.directory,
        env: {
          ...installation.environment(variant),
          TTSC_WATCH_DEBUG_INPUTS: "1",
          ...env,
        },
        execArgv: options,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    for (const stream of [this.child.stdout!, this.child.stderr!]) {
      let rest = "";
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        const at = performance.now();
        const parts = (rest + chunk).split("\n");
        rest = parts.pop()!;
        for (const text of parts) this.lines.push({ at, text });
      });
    }
    this.child.on("message", (message: { id?: string; type?: string }) => {
      if (message.type === "ttsc.watch.settled") this.settled.add(message.id!);
    });
    this.child.once("exit", () => (this.ended = true));
  }

  public async first(): Promise<number> {
    await this.until(() => this.marker(0) !== undefined);
    return this.marker(0)!.at - this.started;
  }

  /** The lines of one edit, with their time since the write. */
  public async edit(edit: IEdit): Promise<ILine[]> {
    const target = path.join(this.directory, edit.file);
    const original =
      this.originals.get(target) ?? fs.readFileSync(target, "utf8");
    this.originals.set(target, original);
    const start = this.lines.length;
    const from = performance.now();
    fs.writeFileSync(target, original + edit.addition);
    await this.until(() => this.marker(start) !== undefined);
    await this.settle(0);
    return this.lines
      .slice(start)
      .map((line) => ({ at: line.at - from, text: line.text }));
  }

  public async settle(pause: number): Promise<void> {
    const id = `settle-${++this.asked}`;
    this.child.send({ id, type: "ttsc.watch.settle" });
    await this.until(() => this.settled.has(id));
    await sleep(pause);
  }

  public async close(): Promise<void> {
    if (!this.ended) this.child.send({ id: "stop", type: "ttsc.watch.stop" });
    for (let turn = 0; turn < 400 && !this.ended; ++turn) await sleep(50);
    if (!this.ended) this.child.kill("SIGKILL");
    for (const [target, original] of this.originals)
      fs.writeFileSync(target, original);
  }

  /** Processes that answered, by the plugin they answer for. */
  public hosts(): Map<number, string> {
    const hosts = new Map<number, string>();
    for (const { text } of this.lines) {
      const reply = replyOf(text);
      if (reply?.pid !== undefined)
        hosts.set(reply.pid, String(reply.plugin ?? "compiler"));
    }
    return hosts;
  }

  private marker(start: number): ILine | undefined {
    return this.lines
      .slice(start)
      .find((line) => /watch build (complete|failed)/.test(line.text));
  }

  private async until(holds: () => boolean): Promise<void> {
    const deadline = performance.now() + 900_000;
    while (!holds()) {
      if (this.ended || performance.now() > deadline)
        throw new Error(
          `the watch did not answer\n${this.lines
            .slice(-40)
            .map((line) => line.text.slice(0, 400))
            .join("\n")}`,
        );
      await sleep(2);
    }
  }
}

interface IReply {
  checkedFiles?: number;
  pid?: number;
  plugin?: string;
  tsconfig?: string;
}

function replyOf(text: string): IReply | undefined {
  const json = /resident reply (\{.*\})/.exec(text)?.[1];
  return json === undefined ? undefined : (JSON.parse(json) as IReply);
}

/** What a line says happened, the same for both versions. */
function milestone(text: string): string | undefined {
  const reply = replyOf(text);
  if (reply !== undefined)
    return `reply of ${reply.plugin ?? "compiler"} for ${path.basename(path.dirname(reply.tsconfig ?? "?"))}`;
  if (text.includes("[ttsc:debug] change")) return "change heard";
  if (text.includes("rebuilding at")) return "build started";
  if (/watch build (complete|failed)/.test(text)) return "marker";
  const debug = /\[ttsc:debug\] ([a-z -]+)/i.exec(text)?.[1];
  return debug === undefined ? undefined : `debug ${debug.trim()}`;
}

/** One session of six rounds, whose first round is not counted. */
async function measured(
  variant: Variant,
  env: NodeJS.ProcessEnv,
  record: (name: string, value: number) => void,
  shown: boolean,
): Promise<void> {
  installation.empty(variant);
  const session = new Session(variant, env);
  try {
    record("launch to first report", await session.first());
    await session.settle(500);
    const took: string[] = [];
    for (let index = 0; index < 7; ++index)
      for (const edit of round(index)) {
        const lines = await session.edit(edit);
        await session.settle(150);
        if (shown && index === 3) {
          say(`--- lines of ${variant}, ${edit.name}`);
          for (const line of lines)
            say(`${line.at.toFixed(1).padStart(8)} ${line.text.slice(0, 330)}`);
        }
        if (index === 0) continue;
        const seen = new Map<string, number>();
        for (const line of lines) {
          const name = milestone(line.text);
          if (name === undefined) continue;
          const count = (seen.get(name) ?? 0) + 1;
          seen.set(name, count);
          record(count === 1 ? name : `${name} (${count})`, line.at);
          const checked = replyOf(line.text)?.checkedFiles;
          if (checked !== undefined && shown)
            took.push(`${edit.name} checked ${checked}`);
        }
        took.push(
          lines
            .find((line) => /watch build (complete|failed)/.test(line.text))!
            .at.toFixed(0),
        );
      }
    say(`${variant} ${JSON.stringify(env)}: ${took.join(", ")}`);
  } finally {
    await session.close();
  }
}

async function phases(turns: number): Promise<void> {
  const samples = new Map<string, Map<Variant, number[]>>();
  // Without the collections that a small heap goal asks for, what is left is
  // the work itself.
  const modes: Record<string, NodeJS.ProcessEnv> = {
    plain: {},
    "GOGC=400": { GOGC: "400" },
  };
  for (let turn = 0; turn < turns; ++turn)
    for (const [mode, env] of Object.entries(modes))
      for (const variant of turn % 2 === 0 ? VARIANTS : [...VARIANTS].reverse())
        await measured(
          variant,
          env,
          (name, value) => {
            const key = `${mode} | ${name}`;
            const both = samples.get(key) ?? new Map<Variant, number[]>();
            samples.set(key, both);
            both.set(variant, [...(both.get(variant) ?? []), value]);
          },
          turn === 0 && mode === "plain",
        );
  say("=== milestones after the write, median [middle half] (n)");
  for (const [key, both] of samples)
    say(
      `${key}: ${VARIANTS.map((variant) => {
        const values = both.get(variant);
        return values === undefined
          ? `${variant} none`
          : `${variant} ${median(values).toFixed(1)} [${quarter(values, 0.25).toFixed(1)}, ${quarter(values, 0.75).toFixed(1)}] (${values.length})`;
      }).join("  ->  ")}`,
    );
}

function perf(...arguments_: string[]): string {
  return execFileSync("sudo", ["perf", ...arguments_], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

const rows = (text: string, count: number): string =>
  text
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("#"))
    .slice(0, count)
    .map((line) => line.trimEnd().slice(0, 220))
    .join("\n");

/** Processor time of each process during twenty edits. */
async function profile(): Promise<void> {
  for (const variant of VARIANTS) {
    installation.empty(variant);
    const session = new Session(variant, {});
    try {
      await session.first();
      await session.settle(500);
      for (const edit of round(0)) {
        await session.edit(edit);
        await session.settle(150);
      }
      const file = path.join(installation.root, `${variant}.perf`);
      const recorder = spawn(
        "sudo",
        `perf record -e cpu-clock -F 499 -a -g -o ${file}`.split(" "),
        { stdio: "ignore" },
      );
      const recorded = new Promise((resolve) => recorder.once("exit", resolve));
      await sleep(1_000);
      for (let index = 1; index < 6; ++index)
        for (const edit of round(index)) {
          await session.edit(edit);
          await session.settle(150);
        }
      execFileSync("sudo", ["pkill", "-INT", "-x", "perf"]);
      await recorded;
      const hosts = session.hosts();
      hosts.set(session.child.pid!, "launcher");
      say(`=== ${variant}: 20 edits at 499 samples a second`);
      say(
        rows(
          perf(
            ..."report --stdio --no-children -g none -n --sort pid -i".split(
              " ",
            ),
            file,
          ),
          12,
        ),
      );
      for (const [pid, name] of hosts) {
        const of = (kind: string, sort: string, count: number): void => {
          say(`--- ${variant}, ${name} (${pid}), ${kind} by ${sort}`);
          say(
            rows(
              perf(
                "report",
                "--stdio",
                `--${kind}`,
                "-g",
                "none",
                "-n",
                "--sort",
                sort,
                "--pid",
                String(pid),
                "-i",
                file,
              ),
              count,
            ),
          );
        };
        of("no-children", "comm", 12);
        of("no-children", "symbol", 45);
        of("children", "symbol", 130);
      }
    } finally {
      await session.close();
    }
  }
}

/** Resident memory of a process: all of it, and what no file backs. */
function resident(pid: number): string {
  const text = fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
  const value = (name: string): string =>
    (Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1]) / 1024)
      .toFixed(1);
  return `${value("Rss")} MiB, anonymous ${value("Anonymous")}`;
}

function tree(root: number): number[] {
  const parents = new Map<number, number>();
  for (const name of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const text = fs.readFileSync(`/proc/${name}/stat`, "utf8");
      const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
      parents.set(Number(name), Number(fields[1]));
    } catch {
      // It ended after the listing.
    }
  }
  const found = [root];
  for (const parent of found)
    for (const [pid, owner] of parents) if (owner === parent) found.push(pid);
  return found;
}

async function rest(turns: number): Promise<void> {
  for (let turn = 0; turn < turns; ++turn)
    for (const variant of turn % 2 === 0 ? VARIANTS : [...VARIANTS].reverse()) {
      installation.empty(variant);
      const heaps = path.join(installation.root, `heaps-${variant}-${turn}`);
      fs.mkdirSync(heaps);
      const session = new Session(variant, { TTSC_LINT_WATCH_HEAP_DIR: heaps });
      const show = (when: string): void => {
        const names = session.hosts();
        for (const pid of tree(session.child.pid!))
          say(
            `${turn} ${variant}, ${when}: ${names.get(pid) ?? (pid === session.child.pid ? "launcher" : "other")} ${resident(pid)}`,
          );
      };
      try {
        await session.first();
        await session.settle(5_000);
        show("5 s after the first build");
        for (let index = 0; index < 6; ++index)
          for (const edit of round(index)) {
            await session.edit(edit);
            await session.settle(500);
          }
        await session.settle(5_000);
        show("5 s after the edits");
        await sleep(55_000);
        show("a minute after the edits");
        if (turn !== 0) continue;
        const lint = [...session.hosts()].find(
          ([, name]) => name === "@ttsc/lint",
        )?.[0];
        if (lint === undefined) throw new Error("no lint host answered");
        process.kill(lint, "SIGUSR1");
        const written = (): string | undefined =>
          fs.readdirSync(heaps).find((name) => name.endsWith(".pb.gz"));
        for (let wait = 0; wait < 1_200 && written() === undefined; ++wait)
          await sleep(50);
        const file = path.join(heaps, written()!);
        fs.copyFileSync(file, path.join(installation.root, `${variant}.heap`));
        for (const order of [[], ["-cum"]]) {
          say(`=== live heap of the lint host, ${variant} ${order.join("")}`);
          say(pprof("-top", ...order, "-nodecount=60", file));
        }
      } finally {
        await session.close();
      }
    }
  say("=== live heap of the lint host, candidate minus release");
  for (const order of [[], ["-cum"]])
    say(
      pprof(
        "-top",
        ...order,
        "-nodecount=70",
        "-diff_base",
        path.join(installation.root, "release.heap"),
        path.join(installation.root, "candidate.heap"),
      ),
    );
}

function pprof(...arguments_: string[]): string {
  return execFileSync("go", ["tool", "pprof", ...arguments_], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
}

interface ICpuProfile {
  nodes: {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
    children?: number[];
  }[];
  startTime: number;
  samples: number[];
  timeDeltas: number[];
}

/** Time of each thread of the launcher between two moments, by function. */
function threads(
  folder: string,
  pid: number,
  from: number,
  to: number,
  edits: number,
): void {
  const read = (name: string): ICpuProfile =>
    JSON.parse(fs.readFileSync(path.join(folder, name), "utf8"));
  const names = fs
    .readdirSync(folder)
    .filter((name) => name.split(".")[3] === String(pid))
    .sort((a, b) => Number(a.split(".")[4]) - Number(b.split(".")[4]));
  if (names.length === 0) {
    say(`no profile of the launcher in ${fs.readdirSync(folder).join(", ")}`);
    return;
  }
  // The main thread's profile starts with the process, and every thread
  // measures by the same clock.
  const origin = read(names[0]!).startTime;
  for (const name of names) {
    const profile = read(name);
    const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
    const parents = new Map<number, number>();
    for (const node of profile.nodes)
      for (const child of node.children ?? []) parents.set(child, node.id);
    const labels = new Map(
      profile.nodes.map(({ id, callFrame }) => [
        id,
        `${callFrame.functionName || "(anonymous)"} ${callFrame.url.split(/[\\/]/).slice(-2).join("/")}:${callFrame.lineNumber + 1}`,
      ]),
    );
    const self = new Map<string, number>();
    const whole = new Map<string, number>();
    const add = (to: Map<string, number>, label: string, value: number) =>
      to.set(label, (to.get(label) ?? 0) + value);
    let busy = 0;
    let clock = profile.startTime;
    profile.samples.forEach((sample, index) => {
      clock += profile.timeDeltas[index]!;
      if (clock < origin + from * 1000 || clock > origin + to * 1000) return;
      // A sample stands for the time until the next one.
      const took = (profile.timeDeltas[index + 1] ?? 0) / 1000 / edits;
      const own = nodes.get(sample)!.callFrame.functionName;
      if (own === "(idle)") return;
      busy += took;
      add(self, labels.get(sample)!, took);
      const seen = new Set<string>();
      for (
        let id: number | undefined = sample;
        id !== undefined;
        id = parents.get(id)
      )
        seen.add(labels.get(id)!);
      for (const label of seen) add(whole, label, took);
    });
    if (busy < 1) continue;
    const top = (times: Map<string, number>, count: number): string =>
      [...times]
        .sort((a, b) => b[1] - a[1])
        .slice(0, count)
        .map(([label, value]) => `${value.toFixed(2).padStart(9)}  ${label}`)
        .join("\n");
    say(
      `--- thread ${name.split(".")[4]}: ${busy.toFixed(1)} ms an edit, self`,
    );
    say(top(self, 40));
    say(`--- thread ${name.split(".")[4]}, with callees`);
    say(top(whole, 90));
  }
}

/** Processor time by function without perf: Node's profiler and Go's own. */
async function cpu(): Promise<void> {
  const profiles = path.join(installation.root, "go-profiles");
  fs.mkdirSync(profiles);
  for (const variant of VARIANTS)
    // The short session is what the long one is compared with, which leaves
    // the edits.
    for (const rounds of [1, 11]) {
      installation.empty(variant);
      const folder = path.join(
        installation.root,
        `node-profiles-${variant}-${rounds}`,
      );
      fs.mkdirSync(folder);
      const session = new Session(
        variant,
        {
          TTSC_LINT_CPUPROFILE: path.join(
            profiles,
            `${variant}-${rounds}.pprof`,
          ),
        },
        rounds === 1 ? [] : ["--cpu-prof", `--cpu-prof-dir=${folder}`],
      );
      let from = 0;
      let to = 0;
      const took: number[] = [];
      try {
        await session.first();
        await session.settle(500);
        for (let index = 0; index < rounds; ++index)
          for (const edit of round(index)) {
            if (index === 1 && from === 0)
              from = performance.now() - session.started;
            const lines = await session.edit(edit);
            await session.settle(150);
            took.push(
              lines.find((line) =>
                /watch build (complete|failed)/.test(line.text),
              )!.at,
            );
          }
        to = performance.now() - session.started;
      } finally {
        await session.close();
      }
      say(
        `=== ${variant}, ${rounds} rounds: ${took.map((time) => time.toFixed(0)).join(", ")}`,
      );
      if (rounds !== 1)
        threads(folder, session.child.pid!, from, to, (rounds - 1) * 4);
    }
  for (const variant of VARIANTS) {
    const file = (rounds: number): string =>
      path.join(profiles, `${variant}-${rounds}.pprof`);
    say(
      `lint profiles of ${variant}: ${[1, 11].map((rounds) => (fs.existsSync(file(rounds)) ? fs.statSync(file(rounds)).size : "none")).join(", ")} bytes`,
    );
    for (const order of [[], ["-cum"]])
      try {
        say(`=== lint host, 40 edits, ${variant} ${order.join("")}`);
        say(
          pprof(
            "-top",
            ...order,
            `-nodecount=${order.length === 0 ? 45 : 120}`,
            "-base",
            file(1),
            file(11),
          ),
        );
      } catch (error) {
        say(`pprof failed: ${String(error).slice(0, 500)}`);
      }
  }
}

/** Requests to the filesystem and process starts of sixteen edits. */
async function calls(): Promise<void> {
  for (const variant of VARIANTS) {
    installation.empty(variant);
    const session = new Session(variant, {});
    try {
      await session.first();
      await session.settle(500);
      for (const edit of round(0)) {
        await session.edit(edit);
        await session.settle(150);
      }
      const names = session.hosts();
      names.set(session.child.pid!, "launcher");
      const file = path.join(installation.root, `${variant}.strace`);
      const tracer = spawn(
        "sudo",
        [
          "strace",
          "-f",
          "-qq",
          "-s",
          "300",
          "-e",
          "trace=%file,%process,getdents64",
          "-o",
          file,
          ...[...names.keys()].flatMap((pid) => ["-p", String(pid)]),
        ],
        { stdio: "ignore" },
      );
      const traced = new Promise((resolve) => tracer.once("exit", resolve));
      await sleep(2_000);
      for (let index = 1; index < 5; ++index)
        for (const edit of round(index)) {
          await session.edit(edit);
          await session.settle(150);
        }
      execFileSync("sudo", ["pkill", "-INT", "-x", "strace"]);
      await traced;
      execFileSync("sudo", ["chmod", "a+r", file]);
      const owner = new Map<string, string>();
      for (const [pid, name] of names)
        for (const task of fs.readdirSync(`/proc/${pid}/task`))
          owner.set(task, name);
      const kinds = new Map<string, number>();
      const places = new Map<string, number>();
      const add = (to: Map<string, number>, label: string): void =>
        void to.set(label, (to.get(label) ?? 0) + 1);
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        const match = /^(\d+)\s+([a-z0-9_]+)\((.*)$/.exec(line);
        if (match === null) continue;
        const label = `${owner.get(match[1]!) ?? "other"} ${match[2]}`;
        add(kinds, label);
        const place = /"([^"]*)"/.exec(match[3]!)?.[1];
        if (place !== undefined)
          add(places, `${label} ${place.replace(installation.root, "")}`);
      }
      const top = (from: Map<string, number>, count: number): string =>
        [...from]
          .sort((a, b) => b[1] - a[1])
          .slice(0, count)
          .map(
            ([label, value]) =>
              `${(value / 16).toFixed(1).padStart(9)}  ${label.slice(0, 220)}`,
          )
          .join("\n");
      say(`=== ${variant}: calls an edit`);
      say(top(kinds, 40));
      say(`=== ${variant}: calls an edit, by place`);
      say(top(places, 90));
    } finally {
      await session.close();
    }
  }
}

/** Open files of the session, by process, kind and place. */
async function files(): Promise<void> {
  say(
    execFileSync(
      "sh",
      [
        "-c",
        "echo soft $(ulimit -Sn) hard $(ulimit -Hn); sysctl kern.maxfiles kern.maxfilesperproc kern.num_files 2>/dev/null || true",
      ],
      { encoding: "utf8" },
    ),
  );
  for (const variant of VARIANTS) {
    installation.empty(variant);
    const session = new Session(variant, {});
    const count = (when: string): void => {
      const pids = [session.child.pid!, ...session.hosts().keys()];
      const names = session.hosts();
      const text = (() => {
        try {
          return execFileSync("lsof", ["-nP", "-p", pids.join(",")], {
            encoding: "utf8",
            maxBuffer: 1 << 28,
            stdio: ["ignore", "pipe", "ignore"],
          });
        } catch (error) {
          // lsof fails when one process of the list ended.
          return String((error as { stdout?: string }).stdout ?? "");
        }
      })();
      const kinds = new Map<string, number>();
      const places = new Map<string, number>();
      for (const line of text.split("\n").slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (!/^\d+/.test(fields[3] ?? "")) continue;
        const owner = names.get(Number(fields[1])) ?? "launcher";
        const kind = `${owner} ${fields[4]}`;
        kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        const place = `${owner} ${(fields[8] ?? "?")
          .replace(installation.root, "")
          .split("/")
          .slice(0, 5)
          .join("/")}`;
        places.set(place, (places.get(place) ?? 0) + 1);
      }
      const most = (from: Map<string, number>, limit: number): string =>
        [...from]
          .sort((a, b) => b[1] - a[1])
          .slice(0, limit)
          .map(([name, amount]) => `${name} ${amount}`)
          .join("; ");
      say(
        `${variant}, ${when} (${((performance.now() - session.started) / 1000).toFixed(0)} s): ${most(kinds, 12)}`,
      );
      say(`    places: ${most(places, 12)}`);
    };
    try {
      say(`${variant} first report ${(await session.first()).toFixed(0)} ms`);
      await session.settle(500);
      count("first report");
      for (let index = 0; index < 6; ++index) {
        for (const edit of round(index)) {
          const lines = await session.edit(edit);
          const marker = lines.find((line) =>
            /watch build (complete|failed)/.test(line.text),
          )!;
          const reported = lines.some((line) => line.text.includes("TS2322"));
          const refused = lines.find((line) => line.text.includes("EMFILE"));
          say(
            `${variant} ${index} ${edit.name}: ${marker.at.toFixed(0)} ms, type error ${reported}${refused === undefined ? "" : `, ${refused.text.slice(0, 200)}`}`,
          );
          await session.settle(150);
        }
        count(`round ${index}`);
      }
    } finally {
      await session.close();
    }
  }
}

const [mode, amount] = process.argv.slice(2);
const turns: number = Number(amount ?? 1);
try {
  installation.installAutomovie();
  await installation.prepare("automovie");
  if (mode === "phases") await phases(turns);
  else if (mode === "profile") await profile();
  else if (mode === "rest") await rest(turns);
  else if (mode === "cpu") await cpu();
  else if (mode === "calls") await calls();
  else if (mode === "files") await files();
  else throw new Error(`unknown mode ${mode}`);
} finally {
  // The files of perf and strace belong to root.
  if (mode === "profile" || mode === "calls")
    execFileSync("sudo", ["rm", "-rf", installation.root]);
  installation.dispose();
}
