// Linux-only companion to automovie-watch.cjs. Samples are serial so one
// compiler never competes with another experiment for the runner's memory.
"use strict";

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { measurementCache, sampleTree, compareSamples, comparisonRows } = require("./workspace-metrics.cjs");

const repo = path.resolve(__dirname, "../../..");
const launcher = (name) => path.join(repo, "packages/ttsc/lib/launcher", name + ".js");
const plugin = (name) => path.join(repo, "packages", name, "lib/index.js");
const read = (file) => fs.readFileSync(file, "utf8");
const milliseconds = (name, read) => ({ name, read, unit: "ms" });
const rss = (name, read) => ({ name, read, unit: "MiB", scale: 1024 });
const peak = rss("Peak tree RSS", (r) => r.peak.totalKiB);
const phases = ["cold", "warm", "edit", "revert"];

// Count construction, not project invocations. Standalone lint builds its
// Program outside the driver's trace, so also retain actual native check starts.
function traceCounts(directory) {
  let programs = 0, checks = 0;
  for (const name of fs.readdirSync(directory)) {
    if (!name.endsWith(".jsonl")) continue;
    for (const line of read(path.join(directory, name)).split("\n")) {
      if (!line) continue;
      const { event, data, argv } = JSON.parse(line);
      assert.notEqual(event, "integrity-failure", JSON.stringify(data));
      if (event === "program-construction") ++programs;
      if (event === "process-result" && data?.started && data.origin === "spawnSyncResilient" && argv?.[1] === "check")
        ++checks;
    }
    fs.unlinkSync(path.join(directory, name));
  }
  return { programs, checks };
}

async function measure(command, args, cwd, env, adapter = false) {
  const started = performance.now();
  const child = cp.spawn(command, args, {
    cwd, env, timeout: 15 * 60_000, killSignal: "SIGKILL",
    stdio: adapter ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
  });
  let peak = { totalKiB: 0 }, idle, settled = false, error;
  const lines = [], trace = {};
  const sample = () => {
    const tree = sampleTree(child.pid);
    if (tree.totalKiB > peak.totalKiB) peak = tree;
    if (settled && tree.totalKiB) idle = tree;
  };
  const timer = setInterval(sample, 50);
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    if (line === "idle") settled = true;
    else if (line === "editing") settled = false;
    else lines.push(line);
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (data) => { stderr += data; });
  if (adapter) child.on("message", (phase) => {
    try {
      trace[phase] = traceCounts(env.TTSC_E2E_TRACE);
      child.send("continue");
    } catch (reason) {
      error = reason;
      child.kill("SIGKILL");
    }
  });
  const code = await new Promise((resolve) => {
    child.on("error", (reason) => { error = reason; });
    child.once("close", resolve);
  });
  clearInterval(timer);
  const duration = performance.now() - started;
  if (error) throw error;
  assert.equal(code, 0, [command, ...args, ...lines, stderr].join("\n"));
  if (!adapter && env.TTSC_E2E_TRACE) Object.assign(trace, traceCounts(env.TTSC_E2E_TRACE));
  return { duration, peak, idle, lines, stderr, trace };
}

// An emit-only plugin is required for file-scoped emit. Its source location
// stays fixed across samples so a fresh fixture can reuse the built host.
function emitPlugin(scratch) {
  const source = path.join(scratch, "module/chain");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(scratch, "module/go.mod"), "module example.com/ttscfilechain\n\ngo 1.26\n");
  fs.copyFileSync(path.join(__dirname, "workspace-chain/chain.go"), path.join(source, "chain.go"));
  fs.writeFileSync(path.join(scratch, "chain.cjs"), "module.exports = () => " +
    "(" + JSON.stringify({ name: "file-chain", source, stage: "transform" }) + ");\n");
}

function fixture(root, lane, compatible) {
  const write = (file, content) => {
    const absolute = path.join(root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, typeof content === "string" ? content : JSON.stringify(content));
  };
  const config = (target, plugins, files, layout = {}) => ({
    compilerOptions: { target, module: "NodeNext", types: [], plugins, ...layout }, files,
  });
  const strip = (configFile) => ({ transform: plugin("strip"), configFile });
  const target = "ES2022";
  const other = compatible ? target : "ES2020";
  write("package.json", { name: "measurement", private: true });
  if (lane === "check") {
    write("tsconfig.json", config(target, [{ transform: plugin("lint") }, strip("strip.config.json")], ["main.ts"]));
    write("main.ts", "export var answer = 42;\n");
    write("lint.config.json", { rules: { "no-var": "warn" } });
    write("strip.config.json", { calls: ["console.log"] });
  } else if (lane === "emit" || lane === "ttsx") {
    write("pnpm-workspace.yaml", "packages: ['packages/*']\n");
    for (const name of ["app", "engine"]) {
      const directory = "packages/" + name + "/";
      const app = name === "app";
      write(directory + "package.json", { name, type: "commonjs" });
      const transform = lane === "emit"
        ? { transform: path.join(path.dirname(root), "chain.cjs"), label: name }
        : strip("strip.config.json");
      write(directory + "tsconfig.json", config(app ? target : other, [transform],
        ["main.ts"], app ? { rootDir: "..", outDir: "lib" } : {}));
      if (lane === "ttsx") write(directory + "strip.config.json", { calls: [app ? "console.info" : "console.log"] });
    }
    const entry = 'import { n } from "../engine/main.js"; ';
    if (lane === "emit") {
      write("packages/app/main.ts", entry + 'export const app = "__CHAIN__"; export const both = [app, n];\n');
      write("packages/engine/main.ts", 'export const n = "__CHAIN__";\n');
    } else {
      write("packages/app/main.ts", entry + 'console.info("app"); console.log(n);\n');
      write("packages/engine/main.ts", 'console.info("info"); console.log("message"); export const n = 42;\n');
    }
  } else {
    // Each solution config routes just its file to a sibling project.
    // The selected configs have identical roots and no references.
    for (const name of ["a", "b"]) {
      const json = name + ".strip.json";
      write(json, { calls: [name === "a" ? "console.log" : "console.warn"] });
      write(name + ".json", config(name === "a" ? target : other, [strip(json)], ["a/main.ts", "b/main.ts"]));
      write(name + "/tsconfig.json", { files: [], references: [{ path: "../" + name + ".json" }] });
      write(name + "/main.ts", 'console.warn("warning"); console.log("message"); export const n = 42;\n');
    }
  }
}

async function runLane(root, lane, compatible, env, prime) {
  fixture(root, lane, compatible);
  if (lane === "check") {
    const args = [launcher("ttsc"), "check"];
    if (!compatible) args.push("--diagnostics");
    const result = await measure(process.execPath, args, root, env);
    const diagnostics = result.lines.join("\n") + result.stderr;
    assert.equal(diagnostics.match(/\[no-var\]/g)?.length, 1, diagnostics);
    assert.equal(result.trace.programs, 1);
    assert.equal(result.trace.checks, compatible ? 1 : 2);
    return { ...result.trace, cold: result.duration, peak: result.peak };
  }
  if (lane === "emit" || lane === "ttsx") {
    const app = path.join(root, "packages/app");
    const runtime = lane === "ttsx";
    const config = path.join(root, "packages/engine", runtime ? "strip.config.json" : "tsconfig.json");
    const original = read(config);
    const changed = runtime ? { calls: ["console.info"] } : JSON.parse(original);
    if (!runtime) changed.compilerOptions.plugins[0].label = "edited";
    const args = runtime ? [launcher("ttsx"), "main.ts"] : [launcher("ttsc"), "-p", "tsconfig.json"];
    const sample = { trace: {}, peak: { totalKiB: 0 } };
    for (const phase of prime ? ["cold"] : phases) {
      if (phase === "edit") fs.writeFileSync(config, JSON.stringify(changed));
      if (phase === "revert") fs.writeFileSync(config, original);
      const result = await measure(process.execPath, args, app, env);
      sample[phase] = result.duration;
      sample.trace[phase] = result.trace;
      if (result.peak.totalKiB > sample.peak.totalKiB) sample.peak = result.peak;
      if (phase === "cold") assert.ok(result.trace.programs > 0, lane + " has no cold Program trace");
      if (runtime) assert.deepEqual(result.lines, [phase === "edit" ? "message" : "info", "42"]);
      else {
        const engine = read(path.join(app, "lib/engine/main.js"));
        const expected = phase === "edit" ? "edited" : "engine";
        assert.ok(engine.includes('exports.n = "' + expected + '";'), engine);
        assert.match(read(path.join(app, "lib/app/main.js")), /exports\.app = "app";/);
      }
    }
    return sample;
  }
  const result = await measure(process.execPath, [path.join(__dirname, "workspace-adapter.cjs"), lane], root, env, true);
  assert.equal(result.trace.cold.programs, compatible ? 1 : 2, JSON.stringify(result.trace));
  return { ...JSON.parse(result.lines.at(-1)), peak: result.peak, trace: result.trace };
}

async function run(fixture, logs, scratch) {
  const comparison = path.join(logs, "comparison.json");
  const candidate = fs.existsSync(comparison)
    ? JSON.parse(read(comparison)).runs.find((run) => run.variant === "candidate").output
    : "";
  const summary = path.join(logs, candidate, "summary.json");
  const { measures } = JSON.parse(read(summary));
  const configs = ["packages/human/tsconfig.json", ...measures.delegated].map((name) => path.resolve(fixture, name));
  assert.equal(measures.delegated.length, 0);
  assert.equal(configs.length, 1);
  const totalPrograms = Object.values(measures.startupPrograms).reduce((sum, count) => sum + count, 0);
  assert.ok(totalPrograms >= 1 && totalPrograms <= 2, JSON.stringify(measures.startupPrograms));
  assert.ok((measures.startupPrograms["@ttsc/lint"] ?? 0) <= 1, JSON.stringify(measures.startupPrograms));
  const output = path.join(logs, "isolation");
  fs.mkdirSync(output, { recursive: true });
  const env = {
    ...process.env,
    ...measurementCache(scratch),
  };
  const reports = { identity: measures.identity, configs, runs: [], comparisons: [] };
  const lines = [
    "## Candidate workspace measurements",
    "",
    "Each table compares two fresh processes per variant, in forward then reverse order. Values are medians [range].",
    "Project inputs are fresh. Native executable and Go object caches are primed. Peak RSS samples the process tree every 50 ms.",
    "The single-Program probe uses one checker on the root Program. Only human receives the error and revert.",
    "Compiler time includes load or update and diagnostics. Lint time includes rule loading, workspace selection and execution.",
    "The disabled resolver has no rules. The normal resolver evaluates each project's config. Neither replay includes typia or watch transport.",
    "Heap profiles come from separate processes after ten idle seconds and between applying the edit and checking diagnostics.",
    "",
  ];
  const compare = (name, before, after, metrics) => {
    const select = (variant) => reports.runs.filter((run) => run.name === name && run.variant === variant);
    const values = compareSamples(metrics, select(before), select(after));
    reports.comparisons.push({ name, before, after, values });
    lines.push("### " + name, "", "| Metric | " + before + " | " + after + " | Change |",
      "| --- | --- | --- | --- |", ...comparisonRows(values), "");
  };
  const record = (name, variant, report) => {
    reports.runs.push({ name, variant, report });
    console.log(name, variant, JSON.stringify(report));
  };
  // Keep independent measurements and their diagnostics when one cohort fails.
  const failures = [];
  const collect = async (name, measure) => {
    try {
      await measure();
    } catch (cause) {
      console.error(name, cause);
      failures.push(new Error(name, { cause }));
    }
  };
  await collect("AutoMovie", async () => {
    const command = path.join(scratch, "automovie-cost");
    cp.execFileSync("go", ["build", "-o", command, path.join(__dirname, "automovie-cost.go")],
      { cwd: repo, env, stdio: "inherit" });
    const probeEnv = {
      ...env,
      TTSC_NODE_BINARY: process.execPath,
      TTSC_TTSX_BINARY: launcher("ttsx"),
      TTSC_PNPM_WORKSPACE_HELPER: path.join(repo, "packages/ttsc/internal/pnpm-workspace.cjs"),
    };
    const modes = ["compiler", "disabled", "normal"];
    let files;
    const check = async (mode, profiles = "") => {
      const { peak, idle, lines } = await measure(command, [mode, profiles, ...configs], fixture, probeEnv);
      const result = JSON.parse(lines.at(-1));
      assert.equal(result.programs, configs.length);
      files ??= result.cold.Files;
      assert.deepEqual(result.cold.Files, files);
      assert.deepEqual(result.edit.Files, [files[0]]);
      assert.deepEqual(result.revert.Files, [files[0]]);
      assert.equal(result.cold.Errors, null);
      assert.deepEqual(result.edit.Errors, [2322]);
      assert.equal(result.revert.Errors, null);
      return { ...result, peak, idle };
    };
    // Prime config executables and caches with the separate heap replays.
    for (const mode of modes) {
      const directory = path.join(output, mode);
      fs.mkdirSync(directory, { recursive: true });
      console.log("Profiling " + mode);
      await check(mode, directory);
      for (const phase of ["idle", "edit"]) {
        const profile = path.join(directory, phase + ".heap.pb.gz");
        const top = cp.execFileSync("go", ["tool", "pprof", "-top", "-sample_index=inuse_space", "-nodecount=20", profile], { env });
        fs.writeFileSync(path.join(directory, phase + ".txt"), top);
      }
    }
    for (const mode of [...modes, ...modes.toReversed()]) record("AutoMovie", mode, await check(mode));
    const costs = [
      ...["cold", "edit", "revert"].map((phase) => milliseconds(phase, (r) => r[phase].CompilerMs + r[phase].LintMs)),
      milliseconds("Cold compiler", (r) => r.cold.CompilerMs),
      { ...milliseconds("Cold lint", (r) => r.cold.LintMs), allowZero: true },
      peak, rss("Idle tree RSS", (r) => r.idle.totalKiB),
    ];
    compare("AutoMovie", "compiler", "disabled", costs);
    compare("AutoMovie", "disabled", "normal", costs);
  });

  lines.push(
    "The check fallback requests diagnostic timing. Its cost includes the extra reporting.",
    "The other variant changes the second target from ES2022 to ES2020. CLI emit still runs each workspace package's plugin chain on the consumer's single Program; runtime selects each package independently.",
    "CLI emit and ttsx time one launch per phase. Each bundler worker times two sequential transforms per phase.",
    "Edits change only the second transform config. Driver Program constructions and separate native check starts are recorded in samples.json.",
    "",
  );
  // The temporary consumers live outside the checkout. Give them the same
  // native compiler and platform dependency as the workspace installation.
  const modules = path.join(scratch, "node_modules");
  fs.mkdirSync(modules);
  fs.symlinkSync(path.dirname(require.resolve("typescript/package.json")), path.join(modules, "typescript"), "dir");
  for (const lane of ["check", "emit", "ttsx", "unplugin", "metro"]) {
    await collect(lane, async () => {
      if (lane === "emit") emitPlugin(scratch);
      const measureLane = async (compatible, prime = false) => {
        const root = fs.mkdtempSync(path.join(scratch, lane + "-"));
        const trace = fs.mkdtempSync(path.join(scratch, "trace-"));
        return runLane(root, lane, compatible, { ...env, TTSC_E2E_TRACE: trace }, prime);
      };
      const variants = lane === "check" ? ["diagnostics", "linked"] : ["mismatched", "matching"];
      // Only check needs both binaries. The other lanes use the same host
      // across both targets, and both adapters use the ttsx strip host.
      if (lane === "check") await measureLane(false, true);
      if (lane === "check" || lane === "emit" || lane === "ttsx") await measureLane(true, true);
      for (const compatible of [false, true, true, false])
        record(lane, variants[Number(compatible)], await measureLane(compatible));
      const names = lane === "check" ? ["cold"] : phases;
      const metrics = names.map((phase) => milliseconds(phase, (r) => r[phase]));
      metrics.push(peak);
      const counts = (name, read) => ({ name, read, unit: "count", allowZero: true });
      if (lane === "check") {
        metrics.push(counts("Driver constructions", (r) => r.programs), counts("Native check starts", (r) => r.checks));
      } else {
        for (const phase of names) metrics.push(counts(phase + " driver constructions", (r) => r.trace[phase].programs));
      }
      compare(lane, ...variants, metrics);
    });
  }
  reports.failures = failures.map((failure) => failure.message);
  fs.writeFileSync(path.join(output, "samples.json"), JSON.stringify(reports, null, 2) + "\n");
  const text = lines.join("\n");
  fs.writeFileSync(path.join(output, "comparison.md"), text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  console.log(text);
  if (failures.length) throw new AggregateError(failures, "Workspace measurements failed");
}

if (require.main === module) {
  assert.equal(process.platform, "linux");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-workspace-cost-"));
  run(path.resolve(process.argv[2]), path.resolve(process.argv[3]), scratch)
    .finally(() => fs.rmSync(scratch, { recursive: true }));
}
