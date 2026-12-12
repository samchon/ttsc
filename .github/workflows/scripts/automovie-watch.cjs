// Runs a scoped `ttsc --noEmit --watch` session over automovie's
// `packages/human`, edits one of its sources three times and asserts the
// session's cache, listing, check and diagnostic behavior from the
// TTSC_WATCH_DEBUG_INPUTS transcript.
//
// Usage: node automovie-watch.cjs <automovie checkout> <log directory> [--profile]
// Profile mode replays the workload on Linux and captures lint's CPU profile
// and its live Go heap at the two settled boundaries.
//
// `packages/human` loads typia alongside `@ttsc/lint`. A root
// watch of automovie needs about 26 GB; this one fits the runner's memory.
//
// Every expectation below is derived from the launcher's code on the branch it
// tests: `runTtsc.ts` (cycle, marker and settle protocol),
// `ResidentCheckWatchSession.ts` (resident replies, resets, recovery checks),
// `WatchTopology.ts` (listings, reported membership, directory refreshes) and
// `WorkspaceProjectWatch.ts` (delegated registration before the first check).
"use strict";

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");

const { measurementCache, sampleTree, compareSamples, fmt, change, comparisonRows } = require("./workspace-metrics.cjs");

const PROJECT = "packages/human";
const CONFIG = "tsconfig.json";
const EDIT_TARGET = "src/index.ts";
const LINT = "@ttsc/lint";
const EVIDENCE = "@ttsc/evidence";
const TYPIA = "typia";
const lintOnly = process.env.AUTOMOVIE_LINT_ONLY === "true";
const producerRoot = path.resolve(__dirname, "../../..");

/** Generous bounds; a slower run fails by timeout instead of hanging the job. */
const ONE_SHOT_TIMEOUT_MS = 60 * 60_000;
const FIRST_BUILD_TIMEOUT_MS = 60 * 60_000;
const CYCLE_TIMEOUT_MS = 20 * 60_000;
const SETTLE_TIMEOUT_MS = 20 * 60_000;
const STOP_TIMEOUT_MS = 2 * 60_000;
/** A settled watch must stay at the same build count across this pause. */
const QUIET_MS = 10_000;
/** The runner has 16 GiB; above this the tree is killed so logs survive. */
const RSS_GUARD_KIB = 14 * 1024 * 1024;
/** The scenario's memory budget, asserted on the peak. */
const RSS_BUDGET_KIB = 12 * 1024 * 1024;
/**
 * An edit cycle's host time over that host's first, cold cycle. The cold
 * cycle loads and checks the whole Program; an edit re-checks only what the
 * edit affects (#2011). The first runs measured 0.20 to 0.23 for lint, and a
 * whole re-check costs about twice that. A shared host reports only the
 * combined cycle, so this lint-only bound applies to separate lint replies.
 */
const MAX_EDIT_RATIO = { [LINT]: 0.35 };

const arguments_ = process.argv.slice(2);
if (arguments_[0] === "--pin" && [2, 3].includes(arguments_.length)) {
  pinFixture(arguments_[1], arguments_[2]);
  return;
}
if (arguments_[0] === "--compare" && arguments_.length === 5) {
  compare(...arguments_.slice(1));
  return;
}
const [automovieArgument, logArgument, option, ...extra] = arguments_;
if (!automovieArgument || !logArgument || (option !== undefined && option !== "--profile") || extra.length !== 0) {
  console.error([
    "usage: automovie-watch.cjs <fixture> <log directory> [--profile]",
    "       automovie-watch.cjs --pin <fixture> [release version]",
    "       automovie-watch.cjs --compare <release fixture> <candidate fixture> <log directory> <version>",
  ].join("\n"));
  process.exit(2);
}
const profiling = option === "--profile";
if (profiling && process.platform !== "linux") {
  console.error("AutoMovie watch profiling requires Linux.");
  process.exit(2);
}
const automovie = path.resolve(automovieArgument);
const logs = path.resolve(logArgument);
const project = path.join(automovie, PROJECT);
const target = path.join(project, EDIT_TARGET);
const cpuProfile = path.join(logs, "lint.cpu.pb.gz");
fs.mkdirSync(logs, { recursive: true });

const started = process.hrtime.bigint();
const clock = () => Number((process.hrtime.bigint() - started) / 1_000_000n);
const seconds = (ms) => (ms === undefined ? "n/a" : `${(ms / 1000).toFixed(1)} s`);
const progress = (message) => console.log(`[automovie-watch +${seconds(clock())}] ${message}`);
const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1bc/g, "");

const assertions = [];
const assert = (name, pass, detail) => {
  assertions.push({ name, pass: pass === true, detail: String(detail ?? "") });
  progress(`${pass === true ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

runWatch().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);

async function runWatch() {
  // Comparison samples already have a private cache. A normal PR smoke
  // test keeps its restored build cache, separate from the manual replay.
  if (!profiling) return main();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-automovie-profile-"));
  try {
    Object.assign(process.env, measurementCache(scratch));
    return await main();
  } finally {
    fs.rmSync(scratch, { recursive: true });
  }
}

async function main() {
  const config = path.join(project, CONFIG);
  if (!fs.existsSync(target)) throw new Error(`edit target is missing: ${target}`);
  const { launcher: ttsc, identity } = verifyInstallation();
  const original = fs.readFileSync(target, "utf8");
  const measures = { identity };
  let watch;
  try {
    const baseline = await runOneShot(ttsc, config);
    measures.oneShot = baseline;
    watch = new WatchSession(ttsc, config);
    await runScenario(watch, original, measures);
    assert("scenario completed", true, "");
  } catch (error) {
    assert("scenario completed", false, error instanceof Error ? error.message : String(error));
  } finally {
    if (watch !== undefined) await watch.stop();
    fs.writeFileSync(target, original);
  }
  if (watch !== undefined) {
    analyze(watch, measures);
    if (profiling) summarizeProfiles(measures);
  }
  report(watch, measures);
  return assertions.every((assertion) => assertion.pass) ? 0 : 1;
}

/** Verify the installed release versions or the candidate's packaged sources. */
function verifyInstallation() {
  const installed = (name) => fs.realpathSync(path.join(project, "node_modules", name));
  const ttscRoot = installed("ttsc");
  const lintRoot = installed(LINT);
  const evidenceRoot = installed(EVIDENCE);
  const manifest = (directory) => readJson(path.join(directory, "package.json"));
  const ttsc = manifest(ttscRoot);
  const lint = manifest(lintRoot);
  const evidence = manifest(evidenceRoot);
  const release = process.env.TTSC_AUTOMOVIE_RELEASE;
  let revision;
  if (release) {
    if (profiling) throw new Error("Live heap profiling requires the candidate lint host.");
    const native = `@ttsc/${process.platform}-${process.arch}`;
    const platform = createRequire(path.join(ttscRoot, "package.json"))(`${native}/package.json`);
    for (const { name, version } of [ttsc, lint, evidence, platform])
      if (version !== release) throw new Error(`expected ${name}@${release}, installed ${version}`);
    revision = `release ${release}`;
  } else {
    const same = (installedFile, producerFile) =>
      fs.readFileSync(installedFile).equals(fs.readFileSync(path.join(producerRoot, producerFile)));
    if (!same(path.join(ttscRoot, "lib/launcher/internal/runTtsc.js"), "packages/ttsc/lib/launcher/internal/runTtsc.js"))
      throw new Error(`installed ttsc is not the candidate: ${ttscRoot}`);
    if (!same(path.join(ttscRoot, "utility/check_serve.go"), "packages/ttsc/utility/check_serve.go"))
      throw new Error(`installed ttsc utility host is not the candidate: ${ttscRoot}`);
    if (!same(path.join(lintRoot, "linthost/check_serve.go"), "packages/lint/linthost/check_serve.go"))
      throw new Error(`installed @ttsc/lint is not the candidate: ${lintRoot}`);
    if (!same(path.join(evidenceRoot, "native/graph_cache.go"), "packages/evidence/native/graph_cache.go"))
      throw new Error(`installed @ttsc/evidence is not the candidate: ${evidenceRoot}`);
    if (profiling && !same(path.join(lintRoot, "plugin/watch_profile_linux.go"), "packages/lint/plugin/watch_profile_linux.go"))
      throw new Error(`installed @ttsc/lint does not have the candidate heap profiler: ${lintRoot}`);
    revision = gitObject(producerRoot, "HEAD");
  }
  const compilerModule = fs.readFileSync(path.join(ttscRoot, "go.mod"), "utf8")
    .match(/^\s*github\.com\/microsoft\/typescript-go\s+(\S+)/m)?.[1];
  if (!compilerModule) throw new Error("installed ttsc does not pin the TypeScript-Go module");
  const hasTypia = fs.existsSync(path.join(project, "node_modules", TYPIA));
  if (lintOnly && hasTypia) throw new Error("lint-only fixture still installs typia in packages/human");
  const identity = {
    revision,
    profiling,
    fixture: gitObject(automovie, "HEAD"),
    lockfile: gitObject(automovie, "HEAD:pnpm-lock.yaml"),
    compilerModule,
    ttsc: ttsc.version,
    lint: lint.version,
    evidence: evidence.version,
    typia: hasTypia ? manifest(installed(TYPIA)).version : null,
    typescript: manifest(installed("typescript")).version,
    node: process.version,
    go: cp.execFileSync(process.env.TTSC_GO_BINARY || "go", ["version"], { cwd: project, encoding: "utf8" }).trim(),
  };
  const expected = lintOnly ? null : typiaVersion(release);
  if (identity.typia !== expected) throw new Error(`expected typia@${expected}, installed ${identity.typia}`);
  progress(`ttsc ${revision} from ${ttscRoot}, typia ${identity.typia}`);
  return { launcher: path.join(ttscRoot, ttsc.bin.ttsc), identity };
}

function gitObject(directory, revision) {
  return cp.execFileSync("git", ["-C", directory, "rev-parse", revision], { encoding: "utf8" }).trim();
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function workspaceYaml() {
  return createRequire(path.join(producerRoot, "packages/evidence/package.json"))("yaml");
}

/** Compare the last separate host with the version selected by this checkout. */
function typiaVersion(release) {
  if (release) return "15.5.0";
  const lock = workspaceYaml().parse(fs.readFileSync(path.join(producerRoot, "pnpm-lock.yaml"), "utf8"));
  return lock.catalogs.samchon.typia.version;
}

function pinFixture(fixture, version) {
  const YAML = workspaceYaml();
  const workspaceFile = path.join(fixture, "pnpm-workspace.yaml");
  const workspace = YAML.parseDocument(fs.readFileSync(workspaceFile, "utf8"));
  if (workspace.errors.length !== 0) throw workspace.errors[0];
  workspace.setIn(["overrides", TYPIA], typiaVersion(version));
  if (version !== undefined) {
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`expected an exact release version, got ${version}`);
    for (const name of ["ttsc", LINT, EVIDENCE, "@ttsc/unplugin", `@ttsc/${process.platform}-${process.arch}`])
      workspace.setIn(["overrides", name], version);
  }
  fs.writeFileSync(workspaceFile, workspace.toString());
}

/** Run both orders on this machine, with a fresh watch process per sample. */
function compare(releaseFixture, candidateFixture, directory, version) {
  if (process.platform !== "linux") throw new Error("AutoMovie RSS measurement requires Linux.");
  const root = path.resolve(directory);
  fs.mkdirSync(root, { recursive: true });
  const env = { ...process.env, GOTOOLCHAIN: "local", GITHUB_STEP_SUMMARY: "" };
  const goRoot = cp.execFileSync("go", ["env", "GOROOT"], { env, encoding: "utf8" }).trim();
  const go = path.join(goRoot, "bin", "go");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-automovie-compare-"));
  try {
    const variants = [
      { name: "release", fixture: releaseFixture, release: version },
      { name: "candidate", fixture: candidateFixture, release: "" },
    ].map((variant) => ({ ...variant, cache: measurementCache(path.join(scratch, variant.name)) }));
    const order = [...variants, ...variants.toReversed()];
    const runs = order.map((variant, index) => {
      const output = path.join(root, `sample-${index + 1}-${variant.name}`);
      const result = cp.spawnSync(process.execPath, [__filename, variant.fixture, output], {
        env: {
          ...env,
          TTSC_AUTOMOVIE_RELEASE: variant.release,
          TTSC_AUTOMOVIE_COMPARE_SAMPLE: "1",
          ...variant.cache,
          TTSC_GO_BINARY: go,
        },
        stdio: "inherit",
      });
      const summary = path.join(output, "summary.json");
      const report = fs.existsSync(summary) ? readJson(summary) : undefined;
      return {
        variant: variant.name, output: path.basename(output),
        status: result.error?.message ?? result.status ?? result.signal ?? 1,
        report,
      };
    });
    const failures = runs.filter((run) => run.status !== 0 || !run.report);
    if (failures.length !== 0) {
      const detail = failures.map((run) => `${run.output}: ${run.status}`).join(", ");
      throw new Error(`watch samples failed, so no comparison was published (${detail})`);
    }
    publishComparison(root, runs);
  } finally {
    fs.rmSync(scratch, { recursive: true });
  }
}

function publishComparison(directory, runs) {
  const { text, result } = describeComparison(runs);
  fs.writeFileSync(path.join(directory, "comparison.md"), text);
  fs.writeFileSync(path.join(directory, "comparison.json"), `${JSON.stringify(result, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
}

function describeComparison(runs) {
  const [first] = runs;
  const identical = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const identity = first.report.measures.identity;
  const residentToolchains = (report) => [...new Set(report.measures.residentToolchains.map((host) => (
    JSON.stringify({ go: host.go, compiler: host.compiler })
  )))].sort();
  const toolchains = residentToolchains(first.report);
  const diagnostics = first.report.measures.oneShot;
  const delegatedByVariant = new Map();
  for (const { variant, report, output } of runs) {
    const current = report.measures.identity;
    const differing = ["fixture", "lockfile", "compilerModule", "typescript", "node", "go"]
      .filter((key) => current[key] !== identity[key]);
    if (current.profiling || differing.length !== 0)
      throw new Error(`${output}: incomparable watch input (${differing.join(", ") || "profiled"})`);
    const observed = residentToolchains(report);
    if (!identical(observed, toolchains))
      throw new Error(`${output}: resident native toolchains ${observed.join(", ")}, expected ${toolchains.join(", ")}`);
    if (report.measures.oneShot.status !== diagnostics.status ||
      !identical(report.measures.oneShot.diagnostics, diagnostics.diagnostics))
      throw new Error(`${output}: one-shot diagnostics differ from the first sample`);
    const sortedDelegated = report.measures.delegated.toSorted();
    if (!delegatedByVariant.has(variant)) delegatedByVariant.set(variant, sortedDelegated);
    else if (!identical(sortedDelegated, delegatedByVariant.get(variant)))
      throw new Error(`${output}: delegated project scope differs within ${variant} samples`);
  }
  const release = runs.filter(({ variant }) => variant === "release");
  const candidate = runs.filter(({ variant }) => variant === "candidate");
  const metrics = [
    { name: "First watch build", unit: "s", read: ({ measures }) => measures.firstBuildMs, scale: 1000 },
    ...Object.keys(first.report.measures.startupStagesMs).map((name) => ({
      name, unit: "s", scale: 1000, allowZero: true, read: ({ measures }) => measures.startupStagesMs[name],
    })),
    { name: "Peak process-tree RSS", unit: "GiB", read: ({ peak }) => peak.totalKiB, scale: 1048576 },
    { name: "RSS after startup", unit: "GiB", read: ({ measures }) => measures.idleAfterStartupKiB, scale: 1048576 },
    { name: "RSS after edits", unit: "GiB", read: ({ measures }) => measures.idleAfterEditsKiB, scale: 1048576 },
    ...first.report.measures.edits.map(({ name }) => ({
      name: `${name} latency`, unit: "s", scale: 1000,
      read: ({ measures }) => measures.edits.find((edit) => edit.name === name)?.latencyMs,
    })),
  ];
  const values = compareSamples(metrics, release, candidate);
  const label = (group) => {
    const { revision, typia } = group[0].report.measures.identity;
    return `${revision} with typia ${typia}`;
  };
  const checks = ["Cold one-shot, including plugin builds", "Warm one-shot"].map((name, index) => ({
    name,
    before: release[index].report.measures.oneShot.durationMs / 1000,
    after: candidate[index].report.measures.oneShot.durationMs / 1000,
  }));
  if (!checks.every(({ before, after }) => [before, after].every((value) => Number.isFinite(value) && value > 0)))
    throw new Error("missing one-shot measurement");
  const text = [
    "## AutoMovie release comparison",
    "",
    `Release \`${label(release)}\`, candidate \`${label(candidate)}\`, fixture \`${identity.fixture}\`.`,
    `TypeScript-Go \`${identity.compilerModule}\`, Node \`${identity.node}\`, Go \`${identity.go}\`.`,
    "",
    "Two runs per revision on one runner in release, candidate, candidate, release order.",
    "Each revision starts with empty native binary and Go object caches. Go module downloads are shared.",
    "Each watch starts with a fresh Program after a one-shot check warms its plugin executables.",
    "",
    "| One-shot check (s) | Release | Candidate | Change |",
    "| --- | --- | --- | --- |",
    ...checks.map(({ name, before, after }) => `| ${name} | ${fmt(before)} | ${fmt(after)} | ${change(before, after)} |`),
    "",
    "| Watch metric | Release median [range] | Candidate median [range] | Change |",
    "| --- | --- | --- | --- |",
    ...comparisonRows(values),
    "",
  ].join("\n");
  const result = {
    runs: runs.map(({ variant, output, report }) => ({
      variant, output, identity: report.measures.identity, programs: report.measures.startupPrograms,
      residentToolchains: report.measures.residentToolchains,
    })),
    checks,
    values,
  };
  return { text, result };
}

/**
 * One-shot check of the same project: the diagnostics every watch build must
 * reproduce. It also builds the lint and typia hosts, so the watch's first
 * build measures checking rather than Go compilation.
 */
async function runOneShot(ttsc, config) {
  progress("one-shot check started");
  const at = clock();
  const output = fs.openSync(path.join(logs, "one-shot.log"), "w");
  let status;
  try {
    const child = cp.spawn(process.execPath, [ttsc, "--noEmit", "-p", config], {
      cwd: project,
      stdio: ["ignore", output, output],
      timeout: ONE_SHOT_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    status = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        if (signal) reject(new Error(`one-shot check terminated by ${signal}`));
        else resolve(code);
      });
    });
  } finally {
    fs.closeSync(output);
  }
  const text = fs.readFileSync(path.join(logs, "one-shot.log"), "utf8");
  const result = { durationMs: clock() - at, status, diagnostics: diagnosticHeaders(text.split("\n")) };
  progress(`one-shot check exited ${status} after ${seconds(result.durationMs)}`);
  return result;
}

/** Normalized diagnostic headers, pretty (`f:1:2 - error X:`) or plain (`f(1,2): error X:`). */
function diagnosticHeaders(lines) {
  const headers = [];
  for (const raw of lines) {
    const line = stripAnsi(raw);
    const match =
      /^(\S.*?):(\d+):(\d+) - (error|warning) ([^:\s]+):/.exec(line) ??
      /^(\S.*?)\((\d+),(\d+)\): (error|warning) ([^:\s]+):/.exec(line);
    if (match) headers.push(`${match[1]}:${match[2]}:${match[3]} ${match[4]} ${match[5]}`);
  }
  return headers.sort();
}

/**
 * A `ttsc --watch` child with an IPC channel for the launcher's settle and
 * stop protocol, its timestamped transcript and the process tree's RSS.
 */
class WatchSession {
  constructor(ttsc, config) {
    this.events = [];
    this.messages = [];
    this.log = fs.openSync(path.join(logs, "watch.log"), "w");
    this.rss = fs.openSync(path.join(logs, "rss.csv"), "w");
    fs.writeSync(this.rss, "seconds,phase,total_mib,processes\n");
    this.phase = "startup";
    this.peaks = {};
    this.peak = { totalKiB: 0 };
    this.heapCaptures = new Map();
    this.spawnedAt = clock();
    this.child = cp.fork(ttsc, ["--watch", "--noEmit", "--preserveWatchOutput", "-p", config], {
      cwd: project,
      env: {
        ...process.env,
        TTSC_WATCH_DEBUG_INPUTS: "1",
        ...(profiling ? { TTSC_LINT_CPUPROFILE: cpuProfile, TTSC_LINT_WATCH_HEAP_DIR: logs } : {}),
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    this.exited = undefined;
    this.child.on("exit", (code, signal) => {
      this.exited = { code, signal };
    });
    this.child.on("message", (message) => this.messages.push(message));
    this.attach(this.child.stdout, "out");
    this.attach(this.child.stderr, "err");
    this.sampler = setInterval(() => this.sample(), 1000);
  }

  attach(stream, name) {
    let rest = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      rest += chunk;
      for (let index = rest.indexOf("\n"); index !== -1; index = rest.indexOf("\n")) {
        this.push(name, rest.slice(0, index));
        rest = rest.slice(index + 1);
      }
    });
    stream.on("end", () => {
      if (rest) this.push(name, rest);
    });
  }

  push(stream, raw) {
    const text = raw.replace(/\r$/, "");
    const event = { at: clock(), stream, text, ...classify(text) };
    this.events.push(event);
    fs.writeSync(this.log, `${(event.at / 1000).toFixed(3)} ${stream} ${text}\n`);
  }

  count(kind) {
    return this.events.filter((event) => event.kind === kind).length;
  }

  sample() {
    if (process.platform !== "linux" || this.exited !== undefined) return;
    const tree = sampleTree(this.child.pid);
    fs.writeSync(
      this.rss,
      `${(clock() / 1000).toFixed(1)},${this.phase},${(tree.totalKiB / 1024).toFixed(0)},${tree.processes.length}\n`,
    );
    this.peaks[this.phase] = Math.max(this.peaks[this.phase] ?? 0, tree.totalKiB);
    if (tree.totalKiB > this.peak.totalKiB) this.peak = { ...tree, phase: this.phase, at: clock() };
    this.idle = tree;
    if (tree.totalKiB > RSS_GUARD_KIB && this.guard === undefined) {
      this.guard = tree.totalKiB;
      for (const process_ of tree.processes) killQuietly(process_.pid);
    }
  }

  /** Poll until `condition` returns a value, failing on exit, timeout or the RSS guard. */
  async until(label, timeoutMs, condition) {
    const deadline = clock() + timeoutMs;
    for (;;) {
      const value = condition();
      if (value !== undefined && value !== false) return value;
      if (this.guard !== undefined)
        throw new Error(`${label}: process tree RSS reached ${(this.guard / 1048576).toFixed(1)} GiB and was killed`);
      if (this.exited !== undefined) throw new Error(`${label}: watch exited ${JSON.stringify(this.exited)}`);
      if (clock() > deadline) throw new Error(`${label}: timed out after ${seconds(timeoutMs)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /**
   * The launcher's settle barrier: its receipt counts completed builds, which
   * travel on stdout, so the barrier holds once that many markers arrived and
   * no newer build started.
   */
  async settle(label) {
    for (;;) {
      const id = crypto.randomUUID();
      this.child.send({ type: "ttsc.watch.settle", id });
      const reply = await this.until(`${label} settle`, SETTLE_TIMEOUT_MS, () =>
        this.messages.find((message) => message?.type === "ttsc.watch.settled" && message.id === id),
      );
      await this.until(`${label} markers`, SETTLE_TIMEOUT_MS, () => this.count("marker") >= reply.builds);
      if (this.count("marker") === reply.builds && this.count("rebuilding") === reply.builds) return reply.builds;
    }
  }

  /** Settled twice across QUIET_MS at the same build count. */
  async quiet(label) {
    for (;;) {
      const before = await this.settle(label);
      await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
      const after = await this.settle(label);
      if (after === before) return after;
    }
  }

  async captureHeap(label) {
    const lintReplies = this.events.filter((event) => event.kind === "reply" && event.data.plugin === LINT);
    const targetReplies = lintReplies.length !== 0
      ? lintReplies
      : this.events.filter((event) => event.kind === "reply" && event.data.plugin === TYPIA);
    const lintPids = new Set(targetReplies.map((event) => event.data.pid));
    const hosts = sampleTree(this.child.pid).processes.filter((entry) => lintPids.has(entry.pid));
    if (hosts.length !== 1) throw new Error(`${label}: expected one live lint host, found ${hosts.length}`);
    const [{ pid, rssKiB }] = hosts;
    const sequence = (this.heapCaptures.get(pid) ?? 0) + 1;
    const name = `${pid}-${sequence}.heap.pb.gz`;
    const file = path.join(logs, name);
    if (fs.existsSync(file)) throw new Error(`heap profile already exists: ${file}`);
    process.kill(pid, "SIGUSR1");
    await this.until(`${label} live lint heap`, STOP_TIMEOUT_MS, () => fs.existsSync(file));
    this.heapCaptures.set(pid, sequence);
    progress(`${label} live lint heap captured from pid ${pid}`);
    return { name, pid, rssKiB };
  }

  async stop() {
    clearInterval(this.sampler);
    this.stoppedAt = this.events.length;
    if (this.exited === undefined && this.child.connected) {
      this.child.send({ type: "ttsc.watch.stop", id: crypto.randomUUID() });
      try {
        await this.until("stop", STOP_TIMEOUT_MS, () => this.exited !== undefined);
      } catch {
        if (process.platform === "linux")
          for (const process_ of sampleTree(this.child.pid).processes) killQuietly(process_.pid);
        else this.child.kill("SIGKILL");
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.closeSync(this.log);
    fs.closeSync(this.rss);
  }
}

/** Classify one transcript line by the launcher's exact output. */
function classify(text) {
  if (text.startsWith("[ttsc] watching ")) return { kind: "watching" };
  if (/\[ttsc\] rebuilding at /.test(text)) return { kind: "rebuilding" };
  const marker = /\[ttsc\] watch build (complete|failed)$/.exec(text);
  if (marker) return { kind: "marker", status: marker[1] };
  if (text.startsWith("[ttsc] watch error on ")) return { kind: "watchError" };
  const unavailable = /^\[ttsc\] project-input watch unavailable on (.+); changes under this root are not being observed$/.exec(text);
  if (unavailable) return { kind: "unavailable", root: unavailable[1] };
  if (!text.startsWith("[ttsc:debug] ")) return { kind: "output" };
  const body = text.slice("[ttsc:debug] ".length);
  if (body === "recovery check") return { kind: "recovery" };
  if (body.startsWith("change ")) return { kind: "change", detail: body.slice(7) };
  for (const [prefix, kind] of [
    ["cycle ", "cycle"],
    ["compiler listing ", "listing"],
    ["compiler membership reported ", "membership"],
    ["compiler directory refresh ", "directoryRefresh"],
    ["resident reply ", "reply"],
    ["resident reset ", "reset"],
    ["resident transport failed ", "transportFailed"],
  ])
    if (body.startsWith(prefix)) {
      try {
        return { kind, data: JSON.parse(body.slice(prefix.length)) };
      } catch {
        return { kind: "malformed" };
      }
    }
  return { kind: "debug" };
}

function killQuietly(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/**
 * Replace the edit target in one rename, so the watch never reads a truncated
 * file: an in-place write can be heard twice and start a second cycle.
 */
function replaceTarget(content) {
  const temporary = path.join(logs, `edit-${crypto.randomUUID()}.tmp`);
  fs.writeFileSync(temporary, content);
  fs.renameSync(temporary, target);
  return clock();
}

async function runScenario(watch, original, measures) {
  watch.phase = "startup";
  await watch.until("watching", FIRST_BUILD_TIMEOUT_MS, () => watch.count("watching") !== 0);
  measures.watchingMs = watch.events.find((event) => event.kind === "watching").at - watch.spawnedAt;
  progress(`watching after ${seconds(measures.watchingMs)}`);
  watch.phase = "first build";
  await watch.until("first build", FIRST_BUILD_TIMEOUT_MS, () => watch.count("marker") !== 0);
  measures.firstBuildMs = watch.events.find((event) => event.kind === "marker").at - watch.spawnedAt;
  progress(`first build after ${seconds(measures.firstBuildMs)}`);
  watch.phase = "settle";
  await watch.quiet("first build");
  measures.startupEnd = watch.events.length;
  measures.idleAfterStartup = watch.idle;
  measures.idleAfterStartupKiB = watch.idle?.totalKiB;
  progress(`quiet after first build at ${seconds(clock())}`);
  if (profiling) measures.heapProfiles = { startup: await watch.captureHeap("startup") };

  measures.edits = [];
  const edits = [
    { name: "harmless edit", content: `${original}\n// ttsc watch experiment: harmless edit\n`, expect: "baseline" },
    {
      name: "type-error edit",
      content: `${original}\nexport const ttscWatchExperimentProbe: number = "ttsc watch experiment";\n`,
      expect: "TS2322",
    },
    { name: "revert", content: original, expect: "baseline" },
  ];
  for (const edit of edits) {
    watch.phase = edit.name;
    const from = watch.events.length;
    const markers = watch.count("marker");
    const writtenAt = replaceTarget(edit.content);
    await watch.until(edit.name, CYCLE_TIMEOUT_MS, () => watch.count("marker") > markers);
    const marker = watch.events.filter((event) => event.kind === "marker")[markers];
    await watch.quiet(edit.name);
    measures.edits.push({ ...edit, from, to: watch.events.length, latencyMs: marker.at - writtenAt });
    progress(`${edit.name}: ${marker.status} after ${seconds(marker.at - writtenAt)}`);
  }
  measures.idleAfterEdits = watch.idle;
  measures.idleAfterEditsKiB = watch.idle?.totalKiB;
  if (process.env.TTSC_AUTOMOVIE_COMPARE_SAMPLE === "1")
    measures.residentToolchains = inspectResidentToolchains(watch, measures);
  if (profiling) measures.heapProfiles.afterEdits = await watch.captureHeap("after edits");
}

/** Read the compiler module and Go version embedded in each checked host. */
function inspectResidentToolchains(watch, measures) {
  const hosts = new Map(watch.events.slice(0, measures.startupEnd)
    .filter((event) => event.kind === "reply")
    .map(({ data }) => [data.pid, data.plugin]));
  if (hosts.size === 0) throw new Error("watch did not report a resident host");
  return [...hosts].map(([pid, plugin]) => {
    const info = JSON.parse(cp.execFileSync(process.env.TTSC_GO_BINARY,
      ["version", "-m", "-json", `/proc/${pid}/exe`], { encoding: "utf8" }));
    const dependency = info.Deps?.find(({ Path }) => Path === "github.com/microsoft/typescript-go");
    const compiler = dependency?.Replace ?? dependency;
    if (compiler?.Version !== measures.identity.compilerModule || !compiler.Sum)
      throw new Error(`${plugin}@${pid}: resolved TypeScript-Go module ${JSON.stringify(compiler)}, expected ${measures.identity.compilerModule} with a module checksum`);
    return { pid, plugin, go: info.GoVersion, compiler };
  });
}

/** One cycle's window: its events, replies by plugin and per-host durations. */
function cycleWindow(watch, from, to) {
  const events = watch.events.slice(from, to);
  const cycle = events.find((event) => event.kind === "cycle");
  const replies = events.filter((event) => event.kind === "reply");
  const markers = events.filter((event) => event.kind === "marker");
  // Within a cycle the consumer's check hosts answer first, then its transform
  // host, then delegated projects (`ResidentCheckWatchSession.runCycle`).
  const rootLint = replies.find((event) => event.data.plugin === LINT);
  const typia = replies.find((event) => event.data.plugin === TYPIA);
  const durations = {};
  if (cycle && rootLint) durations[LINT] = rootLint.at - cycle.at;
  if (rootLint && typia) durations[TYPIA] = typia.at - rootLint.at;
  else if (cycle && typia) durations[TYPIA] = typia.at - cycle.at;
  const firstMarker = markers[0];
  const output = [];
  let inBuild = false;
  for (const event of events) {
    if (event.kind === "rebuilding") inBuild = true;
    else if (event.kind === "marker") inBuild = false;
    else if (inBuild && event.kind === "output") output.push(event.text);
  }
  return { events, cycle, replies, markers, rootLint, typia, durations, firstMarker, output };
}

/**
 * A resident project's identity. One lint process serves every project of the
 * watch (#2087), so a reply names its project by the config it checked.
 */
function projectKey(event) {
  return `${event.data.pid}\0${event.data.tsconfig}`;
}

function countBy(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

function analyze(watch, measures) {
  if (measures.startupEnd === undefined) return;
  const before = watch.stoppedAt ?? watch.events.length;
  const live = watch.events.slice(0, before);
  assert("no watch error", live.every((event) => event.kind !== "watchError"),
    live.filter((event) => event.kind === "watchError").map((event) => event.text).join("; "));
  // A project-input root never strictly contains the project
  // (`projectInputAvailableWatchDirectory`), so inputs published above it,
  // such as the workspace manifest ownership consulted, are reported unobserved.
  const unavailable = live.filter((event) => event.kind === "unavailable").map((event) => path.resolve(project, event.root));
  measures.unavailable = unavailable.map((root) => path.relative(automovie, root) || ".");
  assert("unobserved project-input roots only contain the project",
    unavailable.every((root) => root !== project && !path.relative(root, project).startsWith("..")),
    measures.unavailable.join(", "));
  assert("no malformed debug line", live.every((event) => event.kind !== "malformed"), "");
  assert("no resident reset before stop", live.every((event) => event.kind !== "reset"),
    live.filter((event) => event.kind === "reset").map((event) => JSON.stringify(event.data)).join("; "));
  assert("no resident transport failure", live.every((event) => event.kind !== "transportFailed"), "");
  // Both hosts acknowledge their Program's complete TypeScript report (#1869).
  assert("no recovery check", live.every((event) => event.kind !== "recovery"), "");

  // Startup: no listing at all. Each project's first check reports its
  // Program files, which answer the project's membership instead of a
  // compiler listing beforehand (#2016, #2012).
  const startup = cycleWindow(watch, 0, measures.startupEnd);
  const roots = new Set([path.join(project, CONFIG), fs.realpathSync(path.join(project, CONFIG))]);
  const listings = countBy(startup.events.filter((event) => event.kind === "listing").map((event) => event.data));
  measures.listings = Object.fromEntries([...listings].map(([file, count]) => [path.relative(automovie, file), count]));
  const reported = new Set(startup.events.filter((e) => e.kind === "membership").map((e) => e.data.project));
  const delegated = [...reported].filter((file) => !roots.has(file));
  measures.delegated = delegated.map((file) => path.relative(automovie, file));
  const sharedHost = !lintOnly && !process.env.TTSC_AUTOMOVIE_RELEASE;
  assert("startup: one build", startup.markers.length === 1 && startup.events.filter((e) => e.kind === "rebuilding").length === 1,
    `${startup.markers.length} markers`);
  assert("startup: no project listed", listings.size === 0, JSON.stringify(measures.listings));
  assert("startup: root project's membership came from its check", [...reported].some((file) => roots.has(file)),
    [...reported].map((file) => path.relative(automovie, file)).join(", "));
  assert("startup: single-Program workspace check (no delegated projects)",
    delegated.length === 0 && reported.size === 1,
    delegated.length === 0 ? "0 delegated" : measures.delegated.join(", "));
  const byProject = countBy(startup.replies.map(projectKey));
  const lintReplies = startup.replies.filter((e) => e.data.plugin === LINT);
  const lintPids = new Set(lintReplies.map((e) => e.data.pid));
  const lintProjects = new Set(lintReplies.map((e) => e.data.tsconfig));
  const typiaPids = new Set(startup.replies.filter((e) => e.data.plugin === TYPIA).map((e) => e.data.pid));
  measures.startupReplies = { [LINT]: lintPids.size, [TYPIA]: typiaPids.size };
  measures.startupPrograms = {};
  for (const { data } of startup.replies)
    measures.startupPrograms[data.plugin] = (measures.startupPrograms[data.plugin] ?? 0) + data.programLoads;
  measures.startupChecks = startup.replies.length;
  assert("startup: each resident project checked once", [...byProject.values()].every((count) => count === 1),
    JSON.stringify(Object.fromEntries(byProject)));
  if (sharedHost) {
    assert("startup: single shared resident host answers root project",
      startup.replies.length === 1 && typiaPids.size === 1 && roots.has(startup.typia?.data.tsconfig),
      `${startup.replies.length} replies, tsconfig=${startup.typia?.data.tsconfig}`);
  } else {
    assert("startup: the consumer's lint project answered first", roots.has(startup.rootLint?.data.tsconfig),
      startup.rootLint?.data.tsconfig);
    assert("startup: one lint host serves every reported project",
      lintPids.size === 1 && lintProjects.size === reported.size,
      `${lintPids.size} lint hosts, ${lintProjects.size} lint projects, ${reported.size} reported projects`);
    assert("startup: expected typia host count", typiaPids.size === (lintOnly ? 0 : 1), `${typiaPids.size}`);
  }
  assert("startup: each host loaded its Program once",
    startup.replies.every((event) => event.data.programLoads === 1 && event.data.reused === false), "");
  const baseline = measures.oneShot;
  const baselineStatus = baseline.status === 0 ? "complete" : "failed";
  assert("startup: first build matches the one-shot status", startup.firstMarker?.status === baselineStatus,
    `watch ${startup.firstMarker?.status}, one-shot exit ${baseline.status}`);
  const firstDiagnostics = diagnosticHeaders(startup.output);
  assert("startup: first build diagnostics match the one-shot",
    JSON.stringify(firstDiagnostics) === JSON.stringify(baseline.diagnostics),
    `${firstDiagnostics.length} watch, ${baseline.diagnostics.length} one-shot`);
  measures.startupDurations = startup.durations;
  // These boundaries are observations in the launcher transcript. A span
  // includes all work between its two events, including transport and I/O.
  const membership = startup.events.find((event) => event.kind === "membership");
  const firstReply = startup.rootLint ?? startup.typia;
  const lastReply = startup.replies.at(-1);
  measures.startupStagesMs = {
    "Launch to watching": measures.watchingMs,
    "Watching to root lint reply": firstReply?.at - watch.spawnedAt - measures.watchingMs,
    "Root lint to typia reply": sharedHost || lintOnly ? 0 : startup.durations[TYPIA],
    "Typia to final delegated reply": lastReply?.at - (startup.typia ?? firstReply)?.at,
    "Final reply to first membership": membership?.at - lastReply?.at,
    "First membership to marker": startup.firstMarker?.at - membership?.at,
  };
  assert("startup: complete ordered transcript", Object.values(measures.startupStagesMs)
    .every((value) => Number.isFinite(value) && value >= 0), JSON.stringify(measures.startupStagesMs));

  // Edits: one cycle each, carrying only the edited path to the consumer's own
  // warm hosts; delegated projects (on legacy releases) replay their stored results.
  const targets = new Set([target, fs.realpathSync(target)]);
  const last = new Map(startup.replies.map((event) => [projectKey(event), event.data]));
  const rootLint = startup.rootLint === undefined ? undefined : projectKey(startup.rootLint);
  for (const edit of measures.edits) {
    const cycle = cycleWindow(watch, edit.from, edit.to);
    edit.durations = cycle.durations;
    edit.status = cycle.firstMarker?.status;
    const label = edit.name;
    assert(`${label}: one build`, cycle.markers.length === 1 && cycle.events.filter((e) => e.kind === "rebuilding").length === 1,
      `${cycle.markers.length} markers`);
    const change = cycle.cycle?.data ?? {};
    assert(`${label}: cycle carries only the edited source`,
      change.reload !== true && change.invalidate !== true && change.changed?.length === 1 && targets.has(change.changed[0]),
      JSON.stringify(change));
    const expected = sharedHost ? [TYPIA] : lintOnly || edit.expect === "TS2322" ? [LINT] : [LINT, TYPIA];
    const plugins = cycle.replies.map((event) => event.data.plugin);
    edit.replies = plugins.length;
    // A failing check host ends the cycle's checks, so typia keeps the change
    // buffered for the next cycle (`runCheckPlugins`).
    assert(`${label}: resident checks ${expected.join(" + ")}`,
      JSON.stringify(plugins) === JSON.stringify(expected), plugins.join(" + "));
    assert(`${label}: each project checked at most once`,
      [...countBy(cycle.replies.map(projectKey)).values()].every((count) => count === 1), "");
    assert(`${label}: the consumer's hosts answered`,
      sharedHost
        ? cycle.typia !== undefined && typiaPids.has(cycle.typia.data.pid)
        : rootLint !== undefined && cycle.rootLint !== undefined && projectKey(cycle.rootLint) === rootLint &&
          (cycle.typia === undefined || typiaPids.has(cycle.typia.data.pid)),
      cycle.replies.map((event) => `${event.data.plugin}@${event.data.pid}`).join(", "));
    const warm = cycle.replies.every((event) => {
      const previous = last.get(projectKey(event));
      return event.data.reused === true && previous !== undefined &&
        event.data.programLoads === previous.programLoads && event.data.programUpdates > previous.programUpdates;
    });
    assert(`${label}: hosts reused their Programs`, warm,
      cycle.replies.map((event) => JSON.stringify(event.data)).join("; "));
    for (const event of cycle.replies) last.set(projectKey(event), event.data);
    const refreshes = cycle.events.filter((event) => event.kind === "directoryRefresh");
    const unnamed = refreshes.filter((event) => event.data.changed === null);
    const listed = cycle.events.filter((event) => event.kind === "listing");
    edit.listings = listed.length;
    edit.unnamedRefreshes = unnamed.length;
    // Linux has no access-time events, and a content edit of a member moves no
    // membership; only an unnamed event may refresh, and only it may list. The
    // refreshes one decision gathers share one listing of each project, so no
    // project is listed more often than unnamed refreshes arrived.
    assert(`${label}: no named directory refresh`, refreshes.length === unnamed.length,
      refreshes.filter((event) => event.data.changed !== null).map((event) => JSON.stringify(event.data)).join("; "));
    const listedPerProject = countBy(listed.map((event) => event.data));
    assert(`${label}: no listing beyond one per project per unnamed refresh`,
      [...listedPerProject.values()].every((count) => count <= unnamed.length),
      `${unnamed.length} unnamed refreshes; ${JSON.stringify(Object.fromEntries(listedPerProject))}`);
    const probes = cycle.output.filter((text) => /\berror TS2322\b/.test(stripAnsi(text)));
    if (edit.expect === "TS2322") {
      assert(`${label}: build failed`, cycle.firstMarker?.status === "failed", cycle.firstMarker?.status);
      assert(`${label}: TS2322 reported once`, probes.length === 1 && /index\.ts/.test(stripAnsi(probes[0] ?? "")),
        probes.map(stripAnsi).join(" | ") || "none");
    } else {
      assert(`${label}: build matches the one-shot status`, cycle.firstMarker?.status === baselineStatus,
        cycle.firstMarker?.status);
      assert(`${label}: diagnostics match the one-shot`,
        JSON.stringify(diagnosticHeaders(cycle.output)) === JSON.stringify(baseline.diagnostics), "");
    }
    for (const [plugin, ratio] of Object.entries(MAX_EDIT_RATIO)) {
      const edited = cycle.durations[plugin];
      const cold = startup.durations[plugin];
      if (profiling || edited === undefined || cold === undefined) continue;
      assert(`${label}: ${plugin} re-check within ${ratio} of its cold check`, edited <= cold * ratio,
        `${seconds(edited)} vs ${seconds(cold)}`);
    }
  }

  if (process.platform === "linux" && !profiling)
    assert("peak RSS within budget", watch.peak.totalKiB <= RSS_BUDGET_KIB,
      `${(watch.peak.totalKiB / 1048576).toFixed(2)} GiB`);
}

function summarizeProfiles(measures) {
  const { startup, afterEdits } = measures.heapProfiles ?? {};
  const top = (name, args) => {
    const result = cp.spawnSync("go", ["tool", "pprof", "-top", "-nodecount=20", ...args], { cwd: logs, encoding: "utf8" });
    const output = result.status === 0 ? result.stdout : result.error?.message || result.stderr;
    fs.writeFileSync(path.join(logs, `${name}.txt`), output ?? "");
    assert(`${name} profile readable`, result.status === 0, result.status === 0 ? "" : output);
    if (result.status === 0) progress(`${name}\n${output}`);
  };
  top("lint-cpu", [cpuProfile]);
  if (startup) top("lint-heap-startup", ["-sample_index=inuse_space", startup.name]);
  if (afterEdits) top("lint-heap-after-edits", ["-sample_index=inuse_space", afterEdits.name]);
  if (startup && afterEdits && startup.pid === afterEdits.pid)
    top("lint-heap-change", ["-sample_index=inuse_space", "-base", startup.name, afterEdits.name]);
}

function report(watch, measures) {
  const gib = (kib) => (kib === undefined ? "n/a" : `${(kib / 1048576).toFixed(2)} GiB`);
  const lines = [
    profiling ? "## automovie watch profile replay" : "## automovie watch experiment",
    "",
    `Scope: \`${PROJECT}/${CONFIG}\`, \`ttsc --watch --noEmit\`.`,
    `Edit target: \`${PROJECT}/${EDIT_TARGET}\`.`,
    `Revision: \`${measures.identity.revision}\`. Fixture: \`${measures.identity.fixture}\`. Typia: \`${measures.identity.typia ?? "absent"}\`.`,
    "",
    "| Measure | Value |",
    "| --- | --- |",
    `| One-shot check (includes plugin builds) | ${seconds(measures.oneShot?.durationMs)}, exit ${measures.oneShot?.status} |`,
    `| Time to \`[ttsc] watching\` | ${seconds(measures.watchingMs)} |`,
    `| Time to first build | ${seconds(measures.firstBuildMs)} |`,
  ];
  for (const edit of measures.edits ?? [])
    lines.push(`| ${edit.name} latency | ${seconds(edit.latencyMs)} (${edit.status ?? "n/a"}) |`);
  lines.push(
    `| Peak RSS of the process tree | ${gib(watch?.peak.totalKiB)} (${watch?.peak.phase ?? "n/a"}) |`,
    `| RSS when quiet after startup | ${gib(measures.idleAfterStartupKiB)} |`,
    `| RSS when quiet after the edits | ${gib(measures.idleAfterEditsKiB)} |`,
    `| Delegated projects | ${(measures.delegated ?? []).join(", ") || "n/a"} |`,
    `| Unobserved project-input roots | ${(measures.unavailable ?? []).join(", ") || "none"} |`,
    `| Startup listings per project | ${JSON.stringify(measures.listings ?? {})} |`,
    `| Startup resident hosts | ${JSON.stringify(measures.startupReplies ?? {})} |`,
    `| Startup Programs | ${JSON.stringify(measures.startupPrograms ?? {})} |`,
    "",
    "| Cycle | lint | typia | Resident checks | Listings | Unnamed refreshes |",
    "| --- | --- | --- | --- | --- | --- |",
    `| startup | ${seconds(measures.startupDurations?.[LINT])} | ${seconds(measures.startupDurations?.[TYPIA])} | ${
      measures.startupChecks ?? "n/a"
    } | ${Object.values(measures.listings ?? {}).reduce((sum, count) => sum + count, 0)} | |`,
  );
  for (const edit of measures.edits ?? [])
    lines.push(
      `| ${edit.name} | ${seconds(edit.durations?.[LINT])} | ${seconds(edit.durations?.[TYPIA])} | ${
        edit.replies ?? "n/a"
      } | ${edit.listings ?? "n/a"} | ${edit.unnamedRefreshes ?? "n/a"} |`,
    );
  if (measures.heapProfiles) {
    lines.push("", "| Lint heap capture | PID | RSS before capture | Profile |", "| --- | --- | --- | --- |");
    for (const [label, profile] of Object.entries(measures.heapProfiles))
      lines.push(`| ${label} | ${profile.pid} | ${gib(profile.rssKiB)} | \`${profile.name}\` |`);
  }
  lines.push("", "| Assertion | Result | Detail |", "| --- | --- | --- |");
  for (const assertion of assertions)
    lines.push(`| ${assertion.name} | ${assertion.pass ? "pass" : "**fail**"} | ${assertion.detail.replace(/\|/g, "\\|").slice(0, 300)} |`);
  if (watch?.peak.processes) {
    lines.push("", `Process tree at peak (${seconds(watch.peak.at)}):`, "", "| PID | Command | RSS |", "| --- | --- | --- |");
    for (const process_ of [...watch.peak.processes].sort((a, b) => b.rssKiB - a.rssKiB).slice(0, 12))
      lines.push(`| ${process_.pid} | \`${process_.command}\` | ${gib(process_.rssKiB)} |`);
  }
  const markdown = `${lines.join("\n")}\n`;
  fs.writeFileSync(path.join(logs, "summary.md"), markdown);
  fs.writeFileSync(
    path.join(logs, "summary.json"),
    `${JSON.stringify({ measures: { ...measures, edits: measures.edits?.map(({ content, ...rest }) => rest) }, peak: watch?.peak, assertions }, null, 2)}\n`,
  );
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
  console.log(markdown);
}
