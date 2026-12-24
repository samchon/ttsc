import { execFileSync, fork, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { TtscBenchmarkPerformanceReleaseInstallation } from "../TtscBenchmarkPerformanceReleaseInstallation.ts";
import type { ITtscBenchmarkPerformanceRelease } from "../structures/ITtscBenchmarkPerformanceRelease.ts";

// Temporary, not for merging. Takes the edits of the automovie lane apart
// (samchon/ttsc#2903). Modes: phases, cpu, calls, profile, rest, files,
// collided, spread, released-rules.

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

/**
 * Anonymous memory of a process by the kind of its mapping. An arena of the C
 * library starts at a multiple of 64 MiB, a chunk of V8 at one of 256 KiB.
 */
function mapped(pid: number): string {
  const sizes = new Map<string, number>();
  let place = "";
  for (const line of fs.readFileSync(`/proc/${pid}/smaps`, "utf8").split("\n")) {
    const range = /^([0-9a-f]+)-[0-9a-f]+ \S+ \S+ \S+ \S+\s*(.*)$/.exec(line);
    if (range !== null) {
      const start = parseInt(range[1]!, 16);
      if (range[2] === "[heap]") place = "main arena";
      else if (range[2] !== "") place = "files and named";
      else if (start % 0x4000000 === 0) place = "thread arenas";
      else if (start % 0x40000 === 0) place = "aligned as V8 chunks";
      else place = "other";
      continue;
    }
    const size = /^Anonymous:\s+(\d+) kB/.exec(line)?.[1];
    if (size !== undefined)
      sizes.set(place, (sizes.get(place) ?? 0) + Number(size) / 1024);
  }
  return [...sizes]
    .map(([name, size]) => `${name} ${size.toFixed(1)}`)
    .join(", ");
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

/** A thread in every Go host that answers questions about its own process. */
const GO_PROBE = `package driver

import (
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "runtime/debug"
  "runtime/metrics"
  "runtime/pprof"
  "strconv"
  "strings"
  "sync/atomic"
  "time"
)

// ProbeCounts counts the questions about an entry, by origin and answer.
var ProbeCounts [6]atomic.Int64

func init() {
  if directory := os.Getenv("TTSC_PROBE_DIR"); directory != "" {
    go answerProbe(directory)
    if os.Getenv("TTSC_PROBE_SPANS") != "" {
      runtime.MemProfileRate = 16384
      if percent, err := strconv.Atoi(os.Getenv("TTSC_PROBE_PERCENT")); err == nil {
        debug.SetGCPercent(percent)
      }
      go followHeap(filepath.Join(directory, fmt.Sprintf("%d.timeline", os.Getpid())))
    }
  }
}

// followHeap writes the state of the heap, and where the main goroutine is,
// after each collection and twice a second, for a minute.
func followHeap(name string) {
  file, err := os.Create(name)
  if err != nil {
    return
  }
  defer file.Close()
  names := []string{"/gc/cycles/total:gc-cycles", "/gc/heap/allocs:bytes", "/gc/heap/live:bytes", "/memory/classes/heap/objects:bytes", "/memory/classes/heap/unused:bytes", "/memory/classes/heap/free:bytes", "/memory/classes/heap/released:bytes"}
  samples := make([]metrics.Sample, len(names))
  for index, name := range names {
    samples[index].Name = name
  }
  stacks := make([]byte, 4<<20)
  var cycles uint64
  started, written := time.Now(), time.Time{}
  for time.Since(started) < time.Minute {
    time.Sleep(10 * time.Millisecond)
    metrics.Read(samples)
    if samples[0].Value.Uint64() == cycles && time.Since(written) < 500*time.Millisecond {
      continue
    }
    collected := samples[0].Value.Uint64() != cycles
    cycles, written = samples[0].Value.Uint64(), time.Now()
    var frames []string
    for _, goroutine := range strings.Split(string(stacks[:runtime.Stack(stacks, true)]), "\\n\\n") {
      if !strings.HasPrefix(goroutine, "goroutine 1 ") {
        continue
      }
      for _, line := range strings.Split(goroutine, "\\n") {
        if !strings.HasPrefix(line, "\\t") && (strings.HasPrefix(line, "main.") || strings.Contains(line, "/driver.") || strings.Contains(line, "/linthost.") || strings.Contains(line, "compiler.")) {
          call := line[strings.LastIndex(line, "/")+1:]
          if end := strings.LastIndex(call, "("); end > 0 {
            call = call[:end]
          }
          frames = append(frames, call)
        }
      }
    }
    fmt.Fprintf(file, "%6d ms", time.Since(started).Milliseconds())
    for index, label := range []string{"collections", "allocated", "marked", "objects", "unused", "free", "released"} {
      value := samples[index].Value.Uint64()
      if index != 0 {
        value >>= 20
      }
      fmt.Fprintf(file, ", %s %d", label, value)
    }
    fmt.Fprintf(file, ", after a collection %t, in %s\\n", collected, strings.Join(frames[:min(len(frames), 6)], " < "))
  }
}

func answerProbe(directory string) {
  own := func(name string) string {
    return filepath.Join(directory, fmt.Sprintf("%d.%s", os.Getpid(), name))
  }
  var profile *os.File
  for {
    time.Sleep(20 * time.Millisecond)
    question, err := os.ReadFile(own("ask"))
    if err != nil || os.Remove(own("ask")) != nil {
      continue
    }
    answer := "{}"
    switch string(question) {
    case "stats":
      answer = probeStats()
    case "heap":
      runtime.GC()
      runtime.GC()
      answer = probeStats()
      if profile, err = os.Create(own("heap")); err == nil {
        err = pprof.Lookup("heap").WriteTo(profile, 0)
        profile.Close()
      }
    case "release":
      debug.FreeOSMemory()
      answer = probeStats()
    case "usual":
      debug.SetGCPercent(100)
    case "dump":
      runtime.GC()
      runtime.GC()
      if profile, err = os.Create(own("dump")); err == nil {
        debug.WriteHeapDump(profile.Fd())
        err = profile.Close()
      }
    case "start":
      if profile, err = os.Create(own("cpu")); err == nil {
        err = pprof.StartCPUProfile(profile)
      }
    case "stop":
      pprof.StopCPUProfile()
      err = profile.Close()
    }
    if err != nil {
      answer = fmt.Sprintf("{\\"error\\": %q}", err.Error())
    }
    os.WriteFile(own("part"), []byte(answer), 0o644)
    os.Rename(own("part"), own("answer"))
  }
}

func probeStats() string {
  var memory runtime.MemStats
  runtime.ReadMemStats(&memory)
  spent := []metrics.Sample{{Name: "/cpu/classes/gc/total:cpu-seconds"}, {Name: "/cpu/classes/gc/mark/assist:cpu-seconds"}, {Name: "/cpu/classes/user:cpu-seconds"}, {Name: "/cpu/classes/scavenge/total:cpu-seconds"}, {Name: "/gc/gogc:percent"}, {Name: "/gc/gomemlimit:bytes"}}
  metrics.Read(spent)
  counts := make([]int64, len(ProbeCounts))
  for index := range counts {
    counts[index] = ProbeCounts[index].Load()
  }
  const mebi = 1 << 20
  return fmt.Sprintf("{\\"heap\\": %.1f, \\"spans\\": %.1f, \\"held\\": %.1f, \\"stacks\\": %.1f, \\"runtime\\": %.1f, \\"goal\\": %.1f, \\"allocated\\": %.1f, \\"collections\\": %d, \\"collecting\\": %.1f, \\"assisting\\": %.1f, \\"working\\": %.1f, \\"released\\": %.1f, \\"scavenging\\": %.1f, \\"percent\\": %d, \\"unlimited\\": %t, \\"go\\": %q, \\"asks0\\": %d, \\"asks1\\": %d, \\"asks2\\": %d, \\"asks3\\": %d, \\"asks4\\": %d, \\"asks5\\": %d}",
    float64(memory.HeapAlloc)/mebi, float64(memory.HeapInuse)/mebi, float64(memory.HeapSys-memory.HeapReleased)/mebi, float64(memory.StackSys)/mebi,
    float64(memory.MSpanSys+memory.MCacheSys+memory.BuckHashSys+memory.GCSys+memory.OtherSys)/mebi, float64(memory.NextGC)/mebi,
    float64(memory.TotalAlloc)/mebi, memory.NumGC, 1000*spent[0].Value.Float64(), 1000*spent[1].Value.Float64(), 1000*spent[2].Value.Float64(),
    float64(memory.HeapReleased)/mebi, 1000*spent[3].Value.Float64(), spent[4].Value.Uint64(), spent[5].Value.Uint64() == 1<<63-1, runtime.Version(),
    counts[0], counts[1], counts[2], counts[3], counts[4], counts[5])
}
`;

const LINT_PROBE = `package linthost

import "github.com/samchon/ttsc/packages/ttsc/driver"

func countProbe(origin int, err error) {
  if err == nil {
    origin++
  }
  driver.ProbeCounts[origin].Add(1)
}
`;

/** The same questions for every thread of a Node process. */
const NODE_PROBE = `
const fs = require("node:fs");
const path = require("node:path");
const v8 = require("node:v8");
const { PerformanceObserver, constants } = require("node:perf_hooks");
const { threadId } = require("node:worker_threads");
if (process.env.TTSC_PROBE_DIR) {
  const own = (name) => path.join(process.env.TTSC_PROBE_DIR, process.pid + "-" + threadId + "." + name);
  const collections = { minor: 0, major: 0, collecting: 0 };
  new PerformanceObserver((list) => {
    for (const { detail, duration } of list.getEntries()) {
      if (detail.kind === constants.NODE_PERFORMANCE_GC_MINOR) ++collections.minor;
      else if (detail.kind === constants.NODE_PERFORMANCE_GC_MAJOR) ++collections.major;
      collections.collecting += duration;
    }
  }).observe({ entryTypes: ["gc"] });
  let inspector;
  const post = (method, parameters) => {
    let answer;
    inspector.post(method, parameters, (error, result) => {
      if (error) throw new Error(JSON.stringify(error));
      answer = result;
    });
    return answer;
  };
  const questions = {
    stats: () => {},
    collect: () => global.gc(),
    start: () => {
      inspector = new (require("node:inspector").Session)();
      inspector.connect();
      post("HeapProfiler.startSampling", {
        samplingInterval: 16384,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
    },
    stop: () => fs.writeFileSync(own("allocated"), JSON.stringify(post("HeapProfiler.stopSampling").profile)),
    snapshot: () => void v8.writeHeapSnapshot(own("heapsnapshot")),
  };
  fs.writeFileSync(own("here"), path.basename(process.argv[1] ?? "?"));
  process.once("exit", () => fs.rmSync(own("here"), { force: true }));
  setInterval(() => {
    if (!fs.existsSync(own("ask"))) return;
    const question = fs.readFileSync(own("ask"), "utf8");
    fs.unlinkSync(own("ask"));
    questions[question]();
    const heap = v8.getHeapStatistics();
    const mebi = (value) => Number((value / 1048576).toFixed(1));
    const answer = {
      used: mebi(heap.used_heap_size),
      committed: mebi(heap.total_physical_size),
      malloced: mebi(heap.malloced_memory),
      external: mebi(heap.external_memory),
      ...Object.fromEntries(
        v8.getHeapSpaceStatistics()
          .filter((space) => space.physical_space_size > 1048576)
          .map((space) => [space.space_name, mebi(space.physical_space_size)]),
      ),
      ...collections,
    };
    answer.collecting = Math.round(answer.collecting);
    fs.writeFileSync(own("part"), JSON.stringify(answer));
    fs.renameSync(own("part"), own("answer"));
  }, 50).unref();
}
`;

/** Installed copies of a package, whatever peers they were installed for. */
function copies(variant: Variant, name: string): string[] {
  const store = path.join(installation.root, variant, "node_modules/.pnpm");
  const found = fs
    .readdirSync(store)
    .filter((entry) => entry.startsWith(`${name.replace("/", "+")}@`))
    .map((entry) => path.join(store, entry, "node_modules", name))
    .filter((directory) => fs.existsSync(directory));
  if (found.length === 0) throw new Error(`${variant} has no ${name}`);
  return found;
}

/** Adds the probe of the host to both installations. */
function plantHost(): void {
  for (const variant of VARIANTS)
    for (const directory of copies(variant, "ttsc")) {
      fs.writeFileSync(path.join(directory, "driver/zz_probe.go"), GO_PROBE);
      say(`probe planted in ${directory}`);
    }
}

/** Puts the released rules on the candidate's compiler driver. */
function plantReleasedRules(): void {
  for (const name of ["@ttsc/lint", "@ttsc/evidence"]) {
    const source = copies("release", name)[0]!;
    for (const directory of copies("candidate", name)) {
      fs.rmSync(directory, { recursive: true });
      fs.cpSync(source, directory, { recursive: true });
      say(`${directory} is a copy of ${source}`);
    }
  }
}

/** Adds the probes to both installations, before their plugins are built. */
function plant(): void {
  plantHost();
  for (const directory of copies("candidate", "@ttsc/lint")) {
    const linthost = path.join(directory, "linthost");
    fs.writeFileSync(path.join(linthost, "zz_probe.go"), LINT_PROBE);
    for (const [name, line, origin] of [
      ["workspace_inputs.go", "  c.stats++\n", 0],
      ["workspace_projects.go", "    info, err := stat(path)\n", 2],
      [
        "project_input_reader.go",
        "  physical, info, err := r.settledEntry(name, os.Stat)\n",
        4,
      ],
    ] as const) {
      const file = path.join(linthost, name);
      const text = fs.readFileSync(file, "utf8");
      if (text.split(line).length !== 2)
        throw new Error(`${name} has not one line ${line}`);
      // pnpm links the file from its store.
      fs.rmSync(file);
      fs.writeFileSync(
        file,
        text.replace(line, `${line}  countProbe(${origin}, err)\n`),
      );
    }
  }
}

const probes: string = path.join(installation.root, "probes");
fs.mkdirSync(probes);
const nodeProbe: string = path.join(probes, "probe.cjs");
fs.writeFileSync(nodeProbe, NODE_PROBE);

type Answer = Record<string, number>;

interface IAllocation {
  callFrame: { functionName: string; url: string; lineNumber: number };
  selfSize: number;
  children: IAllocation[];
}

const largest = (sizes: Map<string, number>, count: number): string =>
  [...sizes]
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(
      ([label, size]) =>
        `${(size / 1048576).toFixed(2).padStart(9)} MiB  ${label.slice(0, 160)}`,
    )
    .join("\n");

/** What a thread allocated, whether it was collected or not, by function. */
function showAllocated(title: string, file: string, edits: number): void {
  const self = new Map<string, number>();
  const whole = new Map<string, number>();
  const add = (to: Map<string, number>, label: string, size: number): void =>
    void to.set(label, (to.get(label) ?? 0) + size / edits);
  const visit = (node: IAllocation, above: ReadonlySet<string>): number => {
    const { functionName, url, lineNumber } = node.callFrame;
    const label = `${functionName || "(anonymous)"} ${url
      .split(/[\\/]/)
      .slice(-2)
      .join("/")}:${lineNumber + 1}`;
    const inside = new Set(above).add(label);
    let size = node.selfSize;
    for (const child of node.children) size += visit(child, inside);
    add(self, label, node.selfSize);
    if (!above.has(label)) add(whole, label, size);
    return size;
  };
  const { head } = JSON.parse(fs.readFileSync(file, "utf8")) as {
    head: IAllocation;
  };
  visit(head, new Set());
  say(`=== allocated by one of ${edits} edits, ${title}`);
  say(largest(self, 25));
  say(`=== allocated by one of ${edits} edits, with callees, ${title}`);
  say(largest(whole, 60));
}

interface ISnapshot {
  edges: number[];
  nodes: number[];
  snapshot: {
    meta: {
      edge_fields: string[];
      edge_types: [string[], ...unknown[]];
      node_fields: string[];
      node_types: [string[], ...unknown[]];
    };
  };
  strings: string[];
}

/**
 * The text a thread keeps, by who holds it: the nearest object above it that is
 * no plain container, and the first names from there down. A text belongs to the
 * way by which a breadth-first walk from the roots reaches it first.
 */
function showHolders(title: string, kept: ISnapshot): void {
  const { edges, nodes, snapshot, strings } = kept;
  const { meta } = snapshot;
  const [type, name, size, count] = [
    "type",
    "name",
    "self_size",
    "edge_count",
  ].map((field) => meta.node_fields.indexOf(field)) as [
    number,
    number,
    number,
    number,
  ];
  const [edgeType, edgeName, edgeTo] = ["type", "name_or_index", "to_node"].map(
    (field) => meta.edge_fields.indexOf(field),
  ) as [number, number, number];
  const width = meta.node_fields.length;
  const step = meta.edge_fields.length;
  const total = nodes.length / width;
  const first = new Uint32Array(total + 1);
  for (let node = 0; node < total; ++node)
    first[node + 1] = first[node]! + nodes[node * width + count]! * step;
  // The edge each node was reached by, and the node it starts from.
  const by = new Int32Array(total).fill(-1);
  const from = new Int32Array(total).fill(-1);
  const queue = new Uint32Array(total);
  let filled = 1;
  from[0] = 0;
  for (let at = 0; at < filled; ++at) {
    const node = queue[at]!;
    for (let edge = first[node]!; edge < first[node + 1]!; edge += step) {
      if (meta.edge_types[0][edges[edge + edgeType]!] === "weak") continue;
      const target = edges[edge + edgeTo]! / width;
      if (from[target] !== -1) continue;
      from[target] = node;
      by[target] = edge;
      queue[filled++] = target;
    }
  }
  const kind = (node: number): string =>
    meta.node_types[0][nodes[node * width + type]!]!;
  const label = (node: number): string =>
    strings[nodes[node * width + name]!]!.slice(0, 60);
  const text = (node: number): boolean => /string$/.test(kind(node));
  const plain = /^(Array|Object|Map|Set|system\b.*|\(.*\)|)$/;
  const sizes = new Map<string, number>();
  for (let node = 1; node < total; ++node) {
    if (!text(node)) continue;
    const names: string[] = [];
    let above = node;
    while (above !== 0 && from[above] !== -1) {
      if (kind(above) === "object" && !plain.test(label(above))) break;
      const parent = from[above]!;
      const edge = by[above]!;
      const way = meta.edge_types[0][edges[edge + edgeType]!]!;
      const named = edges[edge + edgeName]!;
      const called =
        way === "element" || way === "hidden" ? "[]" : strings[named]!;
      // Neither the parts of a text nor the stores of a container say anything.
      if (!text(parent) && !/^(elements|table|\d+)$/.test(called))
        names.unshift(called.slice(0, 50));
      above = parent;
    }
    const holder =
      above === 0 ? "(roots)" : from[above] === -1 ? "(weak)" : label(above);
    const key = [holder, ...names.slice(0, 3)].join(".");
    sizes.set(key, (sizes.get(key) ?? 0) + nodes[node * width + size]!);
  }
  say(`=== holders of the text kept by ${title}`);
  say(largest(sizes, 30));
}

/** What a thread keeps, by kind and constructor. */
function showKept(title: string, file: string): void {
  const kept = JSON.parse(fs.readFileSync(file, "utf8")) as ISnapshot;
  const { nodes, snapshot, strings } = kept;
  const { node_fields: fields, node_types: types } = snapshot.meta;
  const [type, name, size] = ["type", "name", "self_size"].map((field) =>
    fields.indexOf(field),
  ) as [number, number, number];
  const sizes = new Map<string, number>();
  for (let at = 0; at < nodes.length; at += fields.length) {
    const kind = types[0][nodes[at + type]!]!;
    const label = /string|code|number|array|hidden/.test(kind)
      ? kind
      : `${kind} ${strings[nodes[at + name]!]}`;
    sizes.set(label, (sizes.get(label) ?? 0) + nodes[at + size]!);
  }
  say(`=== kept by ${title}`);
  say(largest(sizes, 30));
  showHolders(title, kept);
}

/** Threads of a Node process that said they are there, by what they run. */
const threads = (pid: number): Map<string, string> =>
  new Map(
    fs
      .readdirSync(probes)
      .filter((name) => name.startsWith(`${pid}-`) && name.endsWith(".here"))
      .map((name) => [
        name.slice(0, -".here".length),
        fs.readFileSync(path.join(probes, name), "utf8"),
      ]),
  );

/** What a process or a thread answers, which it has a minute for. */
async function ask(pid: number | string, question: string): Promise<Answer> {
  const own = (name: string): string => path.join(probes, `${pid}.${name}`);
  fs.writeFileSync(own("question"), question);
  fs.renameSync(own("question"), own("ask"));
  const limit = typeof pid === "string" ? 2_000 : 6_000;
  for (let wait = 0; wait < limit; ++wait) {
    await sleep(10);
    if (!fs.existsSync(own("answer"))) continue;
    const answer = JSON.parse(fs.readFileSync(own("answer"), "utf8"));
    fs.rmSync(own("answer"));
    if (answer.error !== undefined)
      throw new Error(`${question}: ${answer.error}`);
    return answer;
  }
  throw new Error(`${pid} did not answer ${question}`);
}

/** What a thread answers, or nothing when it was stopped without a word. */
async function askThread(
  thread: string,
  question: string,
): Promise<Answer | undefined> {
  try {
    return await ask(thread, question);
  } catch (error) {
    fs.rmSync(path.join(probes, `${thread}.here`), { force: true });
    say(`thread ${thread}: ${String(error)}`);
    return undefined;
  }
}

const words = (answer: Answer): string =>
  Object.entries(answer)
    .map(([name, value]) => `${name} ${value}`)
    .join(", ");

/** The Go host that checks the project, which is the only one that answers. */
function host(session: Session): number {
  const hosts = [...session.hosts().keys()];
  if (hosts.length !== 1)
    throw new Error(`the hosts are ${[...session.hosts()].join("; ")}`);
  return hosts[0]!;
}

/** Memory and collections of each process, at rest and during edits. */
async function rest(turns: number): Promise<void> {
  const profile = (variant: Variant, moment: string): string =>
    path.join(installation.root, `${variant}.${moment}.heap`);
  for (let turn = 0; turn < turns; ++turn)
    for (const variant of turn % 2 === 0 ? VARIANTS : [...VARIANTS].reverse()) {
      installation.empty(variant);
      const session = new Session(variant, { TTSC_PROBE_DIR: probes }, [
        "--expose-gc",
        "--require",
        nodeProbe,
      ]);
      const launcher = session.child.pid!;
      const names = (): Map<number, string> =>
        session.hosts().set(launcher, "launcher");
      const sizes = (when: string): void => {
        for (const pid of tree(launcher))
          say(
            `${turn} ${variant}, ${when}: ${names().get(pid) ?? "other"} ${resident(pid)}`,
          );
        say(`${turn} ${variant}, ${when}: launcher maps ${mapped(launcher)}`);
      };
      const every = async (when: string, question: string): Promise<void> => {
        for (const [thread, runs] of threads(launcher)) {
          const answer = await askThread(thread, question);
          if (answer !== undefined)
            say(
              `${turn} ${variant}, ${when}, ${question}: thread ${thread.split("-")[1]} ${runs}: ${words(answer)}`,
            );
        }
      };
      const show = async (when: string): Promise<Answer> => {
        sizes(when);
        const answer = await ask(host(session), "stats");
        say(`${turn} ${variant}, ${when}: host ${words(answer)}`);
        await every(when, "stats");
        return answer;
      };
      const heap = async (moment: string): Promise<void> => {
        await ask(host(session), "heap");
        fs.copyFileSync(
          path.join(probes, `${host(session)}.heap`),
          profile(variant, moment),
        );
      };
      const edits = async (from: number, to: number): Promise<void> => {
        for (let index = from; index < to; ++index)
          for (const edit of round(index)) {
            await session.edit(edit);
            await session.settle(150);
          }
      };
      try {
        await session.first();
        await session.settle(5_000);
        await show("after the first build");
        await edits(0, 2);
        // The first turn asks who allocates, which costs memory itself.
        if (turn === 0) {
          await heap("before-the-edits");
          await every("before the edits", "start");
        }
        const before = await show("before the edits");
        await edits(2, 12);
        const after = await show("after the edits");
        if (turn === 0)
          for (const [thread, runs] of threads(launcher)) {
            const allocated = path.join(probes, `${thread}.allocated`);
            if ((await askThread(thread, "stop")) !== undefined)
              showAllocated(
                `${variant}, thread ${thread.split("-")[1]} ${runs}`,
                allocated,
                40,
              );
          }
        say(
          `${turn} ${variant}, one of 40 edits: ${words(
            Object.fromEntries(
              [
                "allocated",
                "collections",
                "collecting",
                "assisting",
                "working",
                ...[0, 1, 2, 3, 4, 5].map((index) => `asks${index}`),
              ].map((name) => [
                name,
                Number(((after[name]! - before[name]!) / 40).toFixed(2)),
              ]),
            ),
          )}`,
        );
        for (const [pause, when] of [
          [5_000, "5 s later"],
          [10_000, "15 s later"],
          [15_000, "30 s later"],
        ] as const) {
          await sleep(pause);
          sizes(when);
          say(
            `${turn} ${variant}, ${when}: host ${words(await ask(host(session), "stats"))}`,
          );
        }
        await sleep(30_000);
        await show("a minute later");
        // What stays once nothing collectable and no free page is held.
        await every("collected", "collect");
        await ask(host(session), "release");
        await sleep(2_000);
        await show("collected");
        // What an explicit release costs the edit after it.
        const costs = new Map<string, number[]>();
        for (let index = 12; index < 17; ++index)
          for (const release of index % 2 === 0 ? [false, true] : [true, false]) {
            await sleep(3_000);
            if (release) await ask(host(session), "release");
            await sleep(1_000);
            const lines = await session.edit(round(2 * index + +release)[1]!);
            const reply = lines.find((line) => replyOf(line.text))!;
            const key = release ? "after a release" : "without a release";
            costs.set(key, [...(costs.get(key) ?? []), Math.round(reply.at)]);
            await session.settle(150);
          }
        for (const [when, times] of costs)
          say(
            `${turn} ${variant}, the host answers an edit ${when}: ${times.join(", ")}`,
          );
        await show("after more edits");
        if (turn !== 0) continue;
        await heap("at-the-end");
        for (const [thread, runs] of threads(launcher)) {
          const kept = path.join(probes, `${thread}.heapsnapshot`);
          if ((await askThread(thread, "snapshot")) !== undefined)
            showKept(
              `${variant}, thread ${thread.split("-")[1]} ${runs}`,
              kept,
            );
        }
      } finally {
        await session.close();
      }
    }
  for (const order of [[], ["-cum"]]) {
    for (const variant of VARIANTS) {
      say(`=== live heap of the host, ${variant} ${order.join("")}`);
      say(
        pprof(
          "-top",
          ...order,
          "-nodecount=60",
          "-sample_index=inuse_space",
          profile(variant, "at-the-end"),
        ),
      );
      say(`=== allocated by 40 edits, ${variant} ${order.join("")}`);
      say(
        pprof(
          "-top",
          ...order,
          "-nodecount=80",
          "-sample_index=alloc_space",
          "-base",
          profile(variant, "before-the-edits"),
          profile(variant, "at-the-end"),
        ),
      );
    }
    say(`=== live heap, candidate minus release ${order.join("")}`);
    say(
      pprof(
        "-top",
        ...order,
        "-nodecount=70",
        "-sample_index=inuse_space",
        "-diff_base",
        profile("release", "at-the-end"),
        profile("candidate", "at-the-end"),
      ),
    );
  }
}

/**
 * Span memory that the host holds beside its live heap: when the first build
 * leaves it, in which size classes, beside whose objects, and whether more
 * frequent collections during that build leave less.
 */
async function spread(turns: number): Promise<void> {
  const settings = VARIANTS.flatMap((variant) =>
    ["", "50"].map((percent) => ({ variant, percent })),
  );
  const samples = new Map<string, number[]>();
  const record = (name: string, value: number): void =>
    void samples.set(name, [...(samples.get(name) ?? []), value]);
  for (let turn = 0; turn < turns; ++turn)
    for (const { variant, percent } of turn % 2 === 0
      ? settings
      : [...settings].reverse()) {
      const label = `${variant}${percent === "" ? "" : ", collected at 50 percent during the first build"}`;
      installation.empty(variant);
      const session = new Session(variant, {
        TTSC_PROBE_DIR: probes,
        TTSC_PROBE_SPANS: "1",
        TTSC_PROBE_PERCENT: percent,
      });
      const rested = async (when: string): Promise<void> => {
        const answer = await ask(host(session), "release");
        say(
          `${turn} ${label}, ${when}: ${resident(host(session))}, host ${words(answer)}`,
        );
        record(`${when}, live | ${label}`, answer.heap!);
        record(`${when}, spare | ${label}`, answer.spans! - answer.heap!);
        record(
          `${when}, resident | ${label}`,
          parseFloat(resident(host(session))),
        );
        if (turn > 1 || (turn === 1 && percent !== "")) return;
        await ask(host(session), "dump");
        const dump = path.join(probes, `${host(session)}.dump`);
        say(`=== spans of ${turn} ${label}, ${when}`);
        say(
          execFileSync(
            "go",
            ["run", path.join(import.meta.dirname, "spans.go"), dump],
            { encoding: "utf8", maxBuffer: 1 << 28 },
          ),
        );
        fs.rmSync(dump);
      };
      try {
        record(`first build | ${label}`, await session.first());
        await ask(host(session), "usual");
        await session.settle(5_000);
        await rested("after the first build");
        for (let index = 0; index < 6; ++index)
          for (const edit of round(index)) {
            const lines = await session.edit(edit);
            await session.settle(150);
            if (index > 0)
              record(
                `edit | ${label}`,
                lines.find((line) => milestone(line.text) === "marker")!.at,
              );
          }
        await session.settle(5_000);
        await rested("after 24 edits");
        say(`=== timeline of ${turn} ${label}`);
        say(
          fs.readFileSync(
            path.join(probes, `${host(session)}.timeline`),
            "utf8",
          ),
        );
      } finally {
        await session.close();
      }
    }
  say("=== spread, median, all or middle half");
  for (const [name, values] of [...samples].sort(([a], [b]) =>
    a < b ? -1 : 1,
  ))
    say(
      `${name}: ${median(values).toFixed(1)} ${
        values.length > 9
          ? `[${quarter(values, 0.25).toFixed(1)}, ${quarter(values, 0.75).toFixed(1)}]`
          : `(${values.map((value) => value.toFixed(1)).join(", ")})`
      }`,
    );
}

/** Each edit's time beside the collections of the host that fell on it. */
async function collided(turns: number): Promise<void> {
  const samples = new Map<string, Map<Variant, number[]>>();
  const record = (variant: Variant, name: string, value: number): void => {
    const both = samples.get(name) ?? new Map<Variant, number[]>();
    samples.set(name, both);
    both.set(variant, [...(both.get(variant) ?? []), value]);
  };
  for (let turn = 0; turn < turns; ++turn)
    for (const variant of turn % 2 === 0 ? VARIANTS : [...VARIANTS].reverse()) {
      installation.empty(variant);
      const session = new Session(variant, { TTSC_PROBE_DIR: probes });
      try {
        await session.first();
        await session.settle(500);
        let before = await ask(host(session), "stats");
        say(`${turn} ${variant}, first build: ${words(before)}`);
        for (let index = 0; index < 6; ++index)
          for (const edit of round(index)) {
            const lines = await session.edit(edit);
            await session.settle(150);
            const after = await ask(host(session), "stats");
            const spent = (name: string): number =>
              after[name]! - before[name]!;
            const at = (name: string): number =>
              lines.find((line) => milestone(line.text) === name)?.at ?? NaN;
            const answered = lines.find((line) => replyOf(line.text))!.at;
            const collections = spent("collections");
            say(
              `${turn} ${variant} ${index} ${edit.name}: started ${at("build started").toFixed(0)}, answered ${answered.toFixed(0)}, reported ${at("marker").toFixed(0)}, collections ${collections}, collecting ${spent("collecting").toFixed(0)}, assisting ${spent("assisting").toFixed(0)}, working ${spent("working").toFixed(0)}, allocated ${spent("allocated").toFixed(0)}, heap ${after.heap}, goal ${after.goal}`,
            );
            const rows = ["working", "collecting", "assisting"].map(
              (name) => [name, spent(name)] as const,
            );
            before = after;
            // The first edit is a row of its own.
            if (index === 0 && edit.name === "entry") continue;
            const group = collections === 0 ? "no collection" : "collections";
            const part = index < 3 ? "rounds 1-3" : "rounds 4-6";
            for (const name of [
              "all",
              part,
              group,
              `${group}, ${part}`,
              `${group}, ${edit.name}`,
            ]) {
              record(variant, `${name} | reported`, at("marker"));
              record(variant, `${name} | answered`, answered);
              for (const [row, value] of rows)
                record(variant, `${name} | ${row}`, value);
            }
          }
      } finally {
        await session.close();
      }
    }
  say("=== edits after the first, mean, median [middle half] (n)");
  for (const [name, both] of [...samples].sort(([a], [b]) => (a < b ? -1 : 1)))
    say(
      `${name}: ${VARIANTS.map((variant) => {
        const values = both.get(variant);
        return values === undefined
          ? `${variant} none`
          : `${variant} ${(values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)}, ${median(values).toFixed(1)} [${quarter(values, 0.25).toFixed(1)}, ${quarter(values, 0.75).toFixed(1)}] (${values.length})`;
      }).join("  ->  ")}`,
    );
}

function pprof(...arguments_: string[]): string {
  return execFileSync("go", ["tool", "pprof", ...arguments_], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
}

/** Processor time of the Go host during forty edits, by its own profiler. */
async function cpu(): Promise<void> {
  const profile = (variant: Variant): string =>
    path.join(installation.root, `${variant}.cpu`);
  for (const variant of VARIANTS) {
    installation.empty(variant);
    const session = new Session(variant, { TTSC_PROBE_DIR: probes });
    const took: number[] = [];
    try {
      await session.first();
      await session.settle(500);
      for (let index = 0; index < 11; ++index) {
        if (index === 1) await ask(host(session), "start");
        for (const edit of round(index)) {
          const lines = await session.edit(edit);
          await session.settle(150);
          took.push(
            lines.find((line) =>
              /watch build (complete|failed)/.test(line.text),
            )!.at,
          );
        }
      }
      await ask(host(session), "stop");
      fs.copyFileSync(
        path.join(probes, `${host(session)}.cpu`),
        profile(variant),
      );
    } finally {
      await session.close();
    }
    say(`=== ${variant}: ${took.map((time) => time.toFixed(0)).join(", ")}`);
  }
  for (const order of [[], ["-cum"]]) {
    for (const variant of VARIANTS) {
      say(`=== host, 40 edits, ${variant} ${order.join("")}`);
      say(
        pprof(
          "-top",
          ...order,
          `-nodecount=${order.length === 0 ? 50 : 140}`,
          profile(variant),
        ),
      );
    }
    say(`=== host, 40 edits, candidate minus release ${order.join("")}`);
    say(
      pprof(
        "-top",
        ...order,
        "-nodecount=100",
        "-diff_base",
        profile("release"),
        profile("candidate"),
      ),
    );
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
  if (mode === "rest" || mode === "cpu" || mode === "collided") plant();
  if (mode === "spread" || mode === "released-rules") plantHost();
  if (mode === "released-rules") plantReleasedRules();
  await installation.prepare("automovie");
  if (mode === "spread" || mode === "released-rules") await spread(turns);
  else if (mode === "phases") await phases(turns);
  else if (mode === "profile") await profile();
  else if (mode === "rest") await rest(turns);
  else if (mode === "cpu") await cpu();
  else if (mode === "collided") await collided(turns);
  else if (mode === "calls") await calls();
  else if (mode === "files") await files();
  else throw new Error(`unknown mode ${mode}`);
} finally {
  // The files of perf and strace belong to root.
  if (mode === "profile" || mode === "calls")
    execFileSync("sudo", ["rm", "-rf", installation.root]);
  installation.dispose();
}
