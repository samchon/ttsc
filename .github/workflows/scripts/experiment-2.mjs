// Temporary, not for merging. Edits of an AutoMovie watch by commits of ttsc.
//
// Usage: node experiment-2.mjs <mode> <minutes> <commit> [<commit> ...]
//   edits  times each edit, in turns over the commits, until minutes are over.
//          Every difference is taken against the first commit.
//   calls  counts the filesystem calls of 20 edits and profiles 20 more.
//
// `head` stands for the commit that is checked out.
import { execFileSync, fork, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [mode, minutes, ...commits] = process.argv.slice(2);
const repository = process.cwd();
const root = fs.realpathSync.native(
  fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, "edits-")),
);
const platform = `${process.platform}-${process.arch}`;
const AUTOMOVIE = "db8bca053c840840fd15e6354cd0fc0e4eec9593";
const probes = path.join(root, "probes");
fs.mkdirSync(probes);

const begun = performance.now();
const say = (text) => void process.stdout.write(`${text}\n`);
const step = (text) =>
  say(`[${((performance.now() - begun) / 60_000).toFixed(1)} min] ${text}`);

function run(command, directory) {
  step(command);
  const result = spawnSync(command, {
    cwd: directory,
    shell: true,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.status !== 0)
    throw new Error(`${command} ended with ${result.status ?? result.signal}`);
}

// ---------------------------------------------------------------------------
// Installation: one build of ttsc and one clone of AutoMovie for each commit.

const clone = (name) => path.join(root, name);
const project = (name) => path.join(clone(name), "packages/human");
const launcher = (name) =>
  path.join(clone(name), "node_modules/ttsc/lib/launcher/ttsc.js");
const state = (name, kind) => path.join(root, `state-${name}`, kind);

function environment(name) {
  const temporary = state(name, "tmp");
  return {
    ...process.env,
    GOTMPDIR: state(name, "gotmp"),
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
  };
}

function install(name) {
  const source = path.join(root, `source-${name}`);
  const commit = name === "head" ? "HEAD" : name;
  run(
    `git worktree add --quiet --detach "${source}" ${commit}`,
    repository,
  );
  run("pnpm install --frozen-lockfile", source);
  const packages = ["ttsc", platform, "lint", "unplugin", "evidence"];
  run(
    `pnpm ${packages
      .map((each) => `--filter ${each === "ttsc" ? each : `@ttsc/${each}`}`)
      .join(" ")} -r --workspace-concurrency=1 build`,
    source,
  );
  const tarballs = path.join(source, "experimental/tarballs");
  fs.mkdirSync(tarballs, { recursive: true });
  for (const each of packages) {
    const file = path.join(
      tarballs,
      each === "ttsc" ? "ttsc.tgz" : `ttsc-${each}.tgz`,
    );
    run(
      `pnpm pack --out "${file}"`,
      path.join(
        source,
        "packages",
        each === platform ? `ttsc-${platform}` : each,
      ),
    );
  }

  fs.mkdirSync(clone(name));
  for (const command of [
    "init --quiet",
    "config core.longpaths true",
    `fetch --quiet --depth 1 https://github.com/samchon/automovie ${AUTOMOVIE}`,
    "checkout --quiet FETCH_HEAD",
  ])
    run(`git ${command}`, clone(name));
  const scripts = path.join(source, ".github/workflows/scripts");
  run(
    `node "${path.join(scripts, "consumer.cjs")}" "${clone(name)}" --package=@ttsc/lint --package=@ttsc/evidence`,
    source,
  );
  run(
    `node "${path.join(scripts, "automovie-watch.cjs")}" --pin "${clone(name)}"`,
    source,
  );
  const { packageManager } = JSON.parse(
    fs.readFileSync(path.join(clone(name), "package.json"), "utf8"),
  );
  run(
    `npx --yes "${packageManager}" --dir ${name} install --no-frozen-lockfile`,
    root,
  );
  for (const kind of ["tmp", "gotmp"])
    fs.mkdirSync(state(name, kind), { recursive: true });

  // The clone has what it needs of the source tree now.
  const { bavail, bsize } = fs.statfsSync(root);
  const free = (bavail * bsize) / 2 ** 30;
  step(`${free.toFixed(1)} GiB are free`);
  if (free < 12) fs.rmSync(source, { force: true, maxRetries: 10, recursive: true });
}

/** Builds the plugin host. All commits share the objects of Go. */
function prepare(name) {
  step(`prepare the host of ${name}`);
  const result = spawnSync(
    process.execPath,
    [launcher(name), "prepare", "-p", "tsconfig.json"],
    {
      cwd: project(name),
      env: environment(name),
      stdio: ["ignore", "inherit", "inherit"],
      timeout: 1_500_000,
    },
  );
  if (result.status !== 0)
    throw new Error(`prepare of ${name} ended with ${result.status}`);
}

/** Forgets what earlier sessions stored, except the built plugins. */
function empty(name) {
  const clear = (directory, keep = []) => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory))
      if (!keep.includes(entry))
        fs.rmSync(path.join(directory, entry), {
          force: true,
          maxRetries: 10,
          recursive: true,
        });
  };
  clear(state(name, "tmp"));
  for (const directory of [clone(name), project(name)]) {
    const cache = path.join(directory, "node_modules/.cache");
    clear(cache, ["ttsc"]);
    clear(path.join(cache, "ttsc"), [
      ".workspace-root",
      "go-build",
      "package-artifacts",
      "plugins",
    ]);
  }
}

// ---------------------------------------------------------------------------
// One watch session.

const round = (index) => [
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

const MARKER = /watch build (complete|failed)/;

function replyOf(text) {
  const json = /resident reply (\{.*\})/.exec(text)?.[1];
  return json === undefined ? undefined : JSON.parse(json);
}

class Session {
  lines = [];
  originals = new Map();
  settled = new Set();
  ended = false;
  asked = 0;

  constructor(name, env = {}) {
    this.directory = project(name);
    this.started = performance.now();
    this.child = fork(
      launcher(name),
      ["--watch", "--preserveWatchOutput", "--noEmit", "-p", "tsconfig.json"],
      {
        cwd: this.directory,
        env: { ...environment(name), TTSC_WATCH_DEBUG_INPUTS: "1", ...env },
        execArgv: [],
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    for (const stream of [this.child.stdout, this.child.stderr]) {
      let rest = "";
      stream.setEncoding("utf8").on("data", (chunk) => {
        const at = performance.now();
        const parts = (rest + chunk).split("\n");
        rest = parts.pop();
        for (const text of parts) this.lines.push({ at, text });
      });
    }
    this.child.on("message", (message) => {
      if (message.type === "ttsc.watch.settled") this.settled.add(message.id);
    });
    this.child.once("exit", () => (this.ended = true));
  }

  async first() {
    await this.until(() => this.marker(0) !== undefined);
    return this.marker(0).at - this.started;
  }

  /** The lines of one edit, with their time since the write. */
  async edit(edit) {
    const target = path.join(this.directory, edit.file);
    const original =
      this.originals.get(target) ?? fs.readFileSync(target, "utf8");
    this.originals.set(target, original);
    const start = this.lines.length;
    const from = performance.now();
    fs.writeFileSync(target, original + edit.addition);
    await this.until(() => this.marker(start) !== undefined);
    await this.settle(0);
    const lines = this.lines
      .slice(start)
      .map((line) => ({ at: line.at - from, text: line.text }));
    if (
      lines.some((line) => line.text.includes("TS2322")) !==
      (edit.name === "error")
    )
      throw new Error(
        `the edit "${edit.name}" has a wrong report\n${this.tail()}`,
      );
    await this.settle(150);
    return lines;
  }

  async settle(pause) {
    const id = `settle-${++this.asked}`;
    this.child.send({ id, type: "ttsc.watch.settle" });
    await this.until(() => this.settled.has(id));
    await sleep(pause);
  }

  async close() {
    if (!this.ended) this.child.send({ id: "stop", type: "ttsc.watch.stop" });
    for (let turn = 0; turn < 400 && !this.ended; ++turn) await sleep(50);
    if (!this.ended) this.child.kill("SIGKILL");
    for (const [target, original] of this.originals)
      fs.writeFileSync(target, original);
  }

  /** The process that checks the project, which alone answers. */
  host() {
    const pids = new Set(
      this.lines
        .map((line) => replyOf(line.text)?.pid)
        .filter((pid) => pid !== undefined),
    );
    if (pids.size !== 1) throw new Error(`the hosts are ${[...pids]}`);
    return [...pids][0];
  }

  marker(start) {
    return this.lines.slice(start).find((line) => MARKER.test(line.text));
  }

  tail() {
    return this.lines
      .slice(-40)
      .map((line) => line.text.slice(0, 400))
      .join("\n");
  }

  async until(holds) {
    const deadline = performance.now() + 600_000;
    while (!holds()) {
      if (this.ended || performance.now() > deadline)
        throw new Error(`the watch did not answer\n${this.tail()}`);
      await sleep(2);
    }
  }
}

function show(title, lines) {
  say(`--- ${title}`);
  for (const line of lines)
    say(`${line.at.toFixed(1).padStart(8)} ${line.text.slice(0, 420)}`);
}

// ---------------------------------------------------------------------------
// Mode edits.

const mean = (values) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;
const median = (values) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const error = (values) => {
  const middle = mean(values);
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - middle) ** 2, 0) /
      (values.length - 1) /
      values.length,
  );
};

/** Each order comes as often as its reverse. */
function order(turn) {
  const shift = turn % commits.length;
  const turned = [...commits.slice(shift), ...commits.slice(0, shift)];
  return Math.floor(turn / commits.length) % 2 === 0
    ? turned
    : turned.reverse();
}

function summarize(samples) {
  say("");
  say("=== time from the write to the report and to the answer of the host, ms");
  const of = (name, kind) =>
    samples.filter(
      (sample) =>
        sample.commit === name && (kind === "all" || sample.name === kind),
    );
  for (const kind of ["all", "entry", "type", "error", "repaired"]) {
    const base = new Map(
      of(commits[0], kind).map((sample) => [sample.key, sample]),
    );
    for (const name of commits) {
      const own = of(name, kind);
      if (own.length < 2) continue;
      const times = own.map((sample) => sample.reported);
      let text = `${kind.padEnd(9)} ${name.padEnd(10)} mean ${mean(times).toFixed(0)}, median ${median(times).toFixed(0)}, answered ${mean(own.map((sample) => sample.answered)).toFixed(0)}, n=${times.length}`;
      if (name !== commits[0]) {
        const pairs = own.filter((sample) => base.has(sample.key));
        const difference = (sample) =>
          sample.reported - base.get(sample.key).reported;
        const all = pairs.map(difference);
        const turns = [...new Set(pairs.map((sample) => sample.turn))].map(
          (turn) =>
            mean(pairs.filter((sample) => sample.turn === turn).map(difference)),
        );
        text += ` | against ${commits[0]} ${mean(all).toFixed(0)}, standard error ${error(all).toFixed(0)} by edits, ${error(turns).toFixed(0)} by ${turns.length} pairs of sessions`;
      }
      say(text);
    }
  }
}

async function edits(rounds) {
  const samples = [];
  const from = performance.now();
  try {
    for (
      let turn = 0;
      turn < 2 || performance.now() - from < Number(minutes) * 60_000;
      ++turn
    )
      for (const name of order(turn)) {
        empty(name);
        const session = new Session(name);
        const took = [];
        try {
          const first = await session.first();
          await session.settle(500);
          for (let index = 0; index <= rounds; ++index)
            for (const edit of round(index)) {
              const lines = await session.edit(edit);
              if (turn === 0 && index === 1)
                show(`${name}, ${edit.name}`, lines);
              // The first round warms the session up.
              if (index === 0) continue;
              const reported = lines.find((line) => MARKER.test(line.text)).at;
              const answered = lines.find((line) => replyOf(line.text)).at;
              took.push(reported.toFixed(0));
              samples.push({
                answered,
                commit: name,
                key: `${turn}/${index}/${edit.name}`,
                name: edit.name,
                reported,
                turn,
              });
            }
          step(
            `${turn} ${name}: first report ${first.toFixed(0)}, edits ${took.join(" ")}`,
          );
        } finally {
          await session.close();
        }
      }
  } finally {
    summarize(samples);
  }
}

// ---------------------------------------------------------------------------
// Mode calls.

// Answers questions about its own process. os.ProbeCount is planted beside it.
const GO_PROBE = String.raw`package driver

import (
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "runtime/metrics"
  "runtime/pprof"
  "sort"
  "strings"
  "sync"
  "sync/atomic"
  "time"
)

type probeCall struct {
  kind    string
  callers [24]uintptr
}

var probeCounting atomic.Bool
var probeCalls sync.Map

func init() {
  directory := os.Getenv("TTSC_PROBE_DIR")
  if directory == "" {
    return
  }
  os.ProbeCount = countProbe
  go answerProbe(directory)
}

func countProbe(kind string) {
  if !probeCounting.Load() {
    return
  }
  call := probeCall{kind: kind}
  runtime.Callers(3, call.callers[:])
  count, known := probeCalls.Load(call)
  if !known {
    count, _ = probeCalls.LoadOrStore(call, new(atomic.Int64))
  }
  count.(*atomic.Int64).Add(1)
}

func writeProbeCalls(name string) error {
  totals, paths := map[string]int64{}, map[string]int64{}
  probeCalls.Range(func(key, value any) bool {
    call, count := key.(probeCall), value.(*atomic.Int64).Load()
    length := 0
    for length < len(call.callers) && call.callers[length] != 0 {
      length++
    }
    path := []string{call.kind}
    frames := runtime.CallersFrames(call.callers[:length])
    for {
      frame, more := frames.Next()
      function := frame.Function[strings.LastIndex(frame.Function, "/")+1:]
      if function == "driver.answerProbe" {
        return true
      }
      if function != "" && len(path) < 11 {
        path = append(path, function)
      }
      if !more {
        break
      }
    }
    totals[call.kind] += count
    paths[strings.Join(path, " < ")] += count
    return true
  })
  var text strings.Builder
  for _, group := range []struct {
    name   string
    counts map[string]int64
  }{{"total", totals}, {"path", paths}} {
    labels := make([]string, 0, len(group.counts))
    for label := range group.counts {
      labels = append(labels, label)
    }
    sort.Slice(labels, func(i, j int) bool { return group.counts[labels[i]] > group.counts[labels[j]] })
    for _, label := range labels {
      fmt.Fprintf(&text, "%s\t%d\t%s\n", group.name, group.counts[label], label)
    }
  }
  return os.WriteFile(name, []byte(text.String()), 0o644)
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
    case "count":
      probeCounting.Store(true)
    case "counted":
      probeCounting.Store(false)
      err = writeProbeCalls(own("calls"))
    case "start":
      if profile, err = os.Create(own("cpu")); err == nil {
        err = pprof.StartCPUProfile(profile)
      }
    case "stop":
      pprof.StopCPUProfile()
      err = profile.Close()
    }
    if err != nil {
      answer = fmt.Sprintf("{\"error\": %q}", err.Error())
    }
    _ = os.WriteFile(own("part"), []byte(answer), 0o644)
    _ = os.Rename(own("part"), own("answer"))
  }
}

func probeStats() string {
  var memory runtime.MemStats
  runtime.ReadMemStats(&memory)
  spent := []metrics.Sample{{Name: "/cpu/classes/gc/total:cpu-seconds"}, {Name: "/cpu/classes/user:cpu-seconds"}}
  metrics.Read(spent)
  return fmt.Sprintf("{\"allocated MiB\": %.1f, \"collections\": %d, \"collecting ms\": %.1f, \"working ms\": %.1f}",
    float64(memory.TotalAlloc)/(1<<20), memory.NumGC, 1000*spent[0].Value.Float64(), 1000*spent[1].Value.Float64())
}
`;

/** Installed copies of a package, whatever peers they were installed for. */
function copies(name, wanted) {
  const store = path.join(clone(name), "node_modules/.pnpm");
  const found = fs
    .readdirSync(store)
    .filter((entry) => entry.startsWith(`${wanted.replace("/", "+")}@`))
    .map((entry) => path.join(store, entry, "node_modules", wanted))
    .filter((directory) => fs.existsSync(directory));
  if (found.length === 0) throw new Error(`${name} has no ${wanted}`);
  return found;
}

/** Counts a call where the function starts, or says that it is not there. */
function plantCount(file, signature, kind, hook, needed = true) {
  const text = fs.readFileSync(file, "utf8");
  const found = text.split("\n").filter((line) => line.startsWith(signature));
  if (found.length !== 1) {
    if (needed) throw new Error(`${file} has ${found.length} of ${signature}`);
    say(`${file} has no ${signature}`);
    return;
  }
  // pnpm links the file from its store.
  fs.rmSync(file, { force: true });
  fs.writeFileSync(
    file,
    text.replace(
      found[0],
      () =>
        `${found[0]}\n\tif ${hook} != nil {\n\t\t${hook}("${kind}")\n\t}\n`,
    ),
  );
}

/** Adds the counters to the Go SDK and the sources of the host. */
function plant(name) {
  for (const directory of copies(name, `@ttsc/${platform}`)) {
    const own = path.join(directory, "bin/go/src/os");
    for (const [file, signature, kind] of [
      ["stat.go", "func Stat(", "os.Stat"],
      ["stat.go", "func Lstat(", "os.Lstat"],
      ["dir.go", "func ReadDir(", "os.ReadDir"],
      ["file.go", "func Readlink(", "os.Readlink"],
      ["file.go", "func OpenFile(", "os.OpenFile"],
    ])
      plantCount(path.join(own, file), signature, kind, "ProbeCount");
    // Beside a function that was just planted, so the file is no link now.
    fs.appendFileSync(
      path.join(own, "dir.go"),
      "\n// ProbeCount hears of each question to the filesystem.\nvar ProbeCount func(kind string)\n",
    );
  }
  for (const directory of copies(name, "ttsc")) {
    fs.writeFileSync(path.join(directory, "driver/zz_probe.go"), GO_PROBE);
    plantCount(
      path.join(directory, "driver/configevaluations/physical_path.go"),
      "func PhysicalPath(",
      "PhysicalPath",
      "os.ProbeCount",
    );
  }
  for (const directory of copies(name, "@ttsc/lint")) {
    plantCount(
      path.join(directory, "linthost/project_input_reader.go"),
      "func (r *projectInputReader) readDirectory(",
      "readDirectory",
      "os.ProbeCount",
      false,
    );
    // On Windows it asks past the functions of os.
    const component = path.join(
      directory,
      `linthost/leads_elsewhere_${process.platform === "win32" ? "windows" : "other"}.go`,
    );
    if (fs.existsSync(component))
      plantCount(
        component,
        "func leadsElsewhere(",
        "leadsElsewhere",
        "os.ProbeCount",
      );
  }
}

async function ask(pid, question) {
  const own = (name) => path.join(probes, `${pid}.${name}`);
  fs.writeFileSync(own("question"), question);
  fs.renameSync(own("question"), own("ask"));
  for (let wait = 0; wait < 6_000; ++wait) {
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

const pprof = (...arguments_) =>
  execFileSync("go", ["tool", "pprof", ...arguments_], {
    encoding: "utf8",
    maxBuffer: 2 ** 28,
    stdio: ["ignore", "pipe", "inherit"],
  });

const UNITS = { hrs: 3_600_000, mins: 60_000, s: 1000, ms: 1, us: 0.001, ns: 0.000001 };

/** The heaviest ways through ttsc's own functions, in ms for one edit. */
function heaviest(profile, count) {
  const sums = new Map();
  for (const block of pprof("-traces", profile).split(/^-+\+-+\r?$/m)) {
    const frames = block
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const start = frames.findIndex((line) =>
      /^[\d.]+(hrs|mins|s|ms|us|ns)\s/.test(line),
    );
    if (start === -1) continue;
    const [, amount, unit, leaf] = /^([\d.]+)([a-z]+)\s+(.*)$/.exec(
      frames[start],
    );
    const stack = [leaf, ...frames.slice(start + 1)].map((frame) =>
      frame.replace(/ \(inline\)$/, ""),
    );
    const own = stack.filter((frame) => frame.includes("github.com/samchon/"));
    const label = (own.length === 0 ? stack.slice(-2) : own.slice(0, 7))
      .map((frame) => frame.slice(frame.lastIndexOf("/") + 1))
      .join(" < ");
    sums.set(label, (sums.get(label) ?? 0) + Number(amount) * UNITS[unit]);
  }
  return [...sums]
    .sort((a, b) => b[1] - a[1])
    .slice(0, count)
    .map(([label, sum]) => `${(sum / 20).toFixed(1).padStart(8)} ms  ${label}`)
    .join("\n");
}

async function calls() {
  const profiles = new Map();
  for (const name of commits) {
    empty(name);
    const session = new Session(name, { TTSC_PROBE_DIR: probes });
    const took = { counted: [], profiled: [] };
    try {
      await session.first();
      await session.settle(500);
      for (const edit of round(0)) await session.edit(edit);
      const host = session.host();
      const twenty = async (from, into) => {
        for (let index = from; index < from + 5; ++index)
          for (const edit of round(index)) {
            const lines = await session.edit(edit);
            into.push(lines.find((line) => MARKER.test(line.text)).at);
          }
      };
      await ask(host, "count");
      await twenty(1, took.counted);
      await ask(host, "counted");
      const before = await ask(host, "stats");
      await ask(host, "start");
      await twenty(6, took.profiled);
      await ask(host, "stop");
      const after = await ask(host, "stats");

      const rows = fs
        .readFileSync(path.join(probes, `${host}.calls`), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("\t"));
      say(`=== ${name}: calls of one edit, all`);
      for (const [group, count, label] of rows)
        if (group === "total")
          say(`${(count / 20).toFixed(1).padStart(9)}  ${label}`);
      say(`=== ${name}: calls of one edit, the 25 heaviest ways`);
      for (const [, count, label] of rows
        .filter(([group]) => group === "path")
        .slice(0, 25))
        say(`${(count / 20).toFixed(1).padStart(9)}  ${label}`);
      say(
        `=== ${name}: one edit ${Object.keys(after)
          .map(
            (key) =>
              `${key} ${((after[key] - before[key]) / 20).toFixed(1)}`,
          )
          .join(", ")}`,
      );
      say(
        `=== ${name}: mean of an edit ${mean(took.counted).toFixed(0)} ms while counted, ${mean(took.profiled).toFixed(0)} ms while profiled`,
      );
      const profile = path.join(root, `${name}.cpu`);
      fs.copyFileSync(path.join(probes, `${host}.cpu`), profile);
      profiles.set(name, profile);
    } finally {
      await session.close();
    }
  }
  for (const [name, profile] of profiles) {
    say(`=== ${name}: processor time of one edit by its ten heaviest ways`);
    say(heaviest(profile, 10));
    say(`=== ${name}: 20 edits, functions`);
    say(pprof("-top", "-nodecount=30", profile));
    say(`=== ${name}: 20 edits, functions with what they call`);
    say(pprof("-top", "-cum", "-nodecount=90", profile));
    if (name === commits[0]) continue;
    for (const by of [[], ["-cum"]]) {
      say(`=== ${name} minus ${commits[0]}, 20 edits ${by.join("")}`);
      say(
        pprof(
          "-top",
          ...by,
          "-nodecount=60",
          "-diff_base",
          profiles.get(commits[0]),
          profile,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------

if (!["edits", "calls"].includes(mode) || commits.length < 2)
  throw new Error("experiment-2.mjs <edits|calls> <minutes> <commit> <commit> ...");
run("git config core.longpaths true", repository);
for (const name of commits) install(name);
if (mode === "calls") for (const name of commits) plant(name);
for (const name of commits) prepare(name);
if (mode === "calls") await calls();
else await edits(commits.length > 2 ? 5 : 3);
step("done");
