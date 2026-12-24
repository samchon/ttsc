/**
 * Shared helpers for tests that exercise the source-plugin build pipeline
 * (`buildSourcePlugin`, `computeCacheKey`, `resolvePluginCacheRoot`,
 * `resolveSourceBuildCachePaths`). Provides a cross-platform fake `go`
 * executable that satisfies the commands ttsc issues during plugin compilation
 * without running a real Go toolchain.
 */
import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import nodeChildProcessForTrace from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PluginBuildLockProtocol } from "../../../../../../packages/ttsc/lib/plugin/internal/source/PluginBuildLockProtocol.js";
import { SourceBuildCacheLayout } from "../../../../../../packages/ttsc/lib/plugin/internal/source/SourceBuildCacheLayout.js";
import { acquirePluginBuildLock } from "../../../../../../packages/ttsc/lib/plugin/internal/source/acquirePluginBuildLock.js";
import { autoQuoteGoModToken } from "../../../../../../packages/ttsc/lib/plugin/internal/source/autoQuoteGoModToken.js";
import { buildSourcePlugin } from "../../../../../../packages/ttsc/lib/plugin/internal/source/buildSourcePlugin.js";
import { computeCacheKey } from "../../../../../../packages/ttsc/lib/plugin/internal/source/computeCacheKey.js";
import { ensureExecutableGoToolchain } from "../../../../../../packages/ttsc/lib/plugin/internal/source/ensureExecutableGoToolchain.js";
import { formatDuration } from "../../../../../../packages/ttsc/lib/plugin/internal/source/formatDuration.js";
import { formatGoWorkPath } from "../../../../../../packages/ttsc/lib/plugin/internal/source/formatGoWorkPath.js";
import { inspectPluginBuildLock } from "../../../../../../packages/ttsc/lib/plugin/internal/source/inspectPluginBuildLock.js";
import { pruneCacheFileRoot } from "../../../../../../packages/ttsc/lib/plugin/internal/source/pruneCacheFileRoot.js";
import { pruneGoBuildCacheRoot } from "../../../../../../packages/ttsc/lib/plugin/internal/source/pruneGoBuildCacheRoot.js";
import { prunePluginCacheRoot } from "../../../../../../packages/ttsc/lib/plugin/internal/source/prunePluginCacheRoot.js";
import { reclaimPluginBuildLock } from "../../../../../../packages/ttsc/lib/plugin/internal/source/reclaimPluginBuildLock.js";
import { recordCacheFileUse } from "../../../../../../packages/ttsc/lib/plugin/internal/source/recordCacheFileUse.js";
import { releasePluginBuildLock } from "../../../../../../packages/ttsc/lib/plugin/internal/source/releasePluginBuildLock.js";
import { resolvePluginCacheRoot } from "../../../../../../packages/ttsc/lib/plugin/internal/source/resolvePluginCacheRoot.js";
import { resolveSourceBuildCachePaths } from "../../../../../../packages/ttsc/lib/plugin/internal/source/resolveSourceBuildCachePaths.js";
import { waitForPluginBinary } from "../../../../../../packages/ttsc/lib/plugin/internal/source/waitForPluginBinary.js";
import { withGoBuildCacheLease } from "../../../../../../packages/ttsc/lib/plugin/internal/source/withGoBuildCacheLease.js";
import { E2eProcessTrace } from "../../../../../utils/src/E2eProcessTrace";

const child_process = { ...nodeChildProcessForTrace, ...E2eProcessTrace };

/**
 * Writes a fake `go` executable (Node.js script) into `root` and returns its
 * path. The script handles `go version`, `go env -json`, `go mod edit -json`,
 * the package-selection `go list -find -e -json`, and `go build`, verifying
 * that expected copied source files are present before writing a stub binary to
 * the `-o` output path.
 *
 * On Windows the wrapper is a `.cmd` batch file; on POSIX it is a shell script.
 * Pass `{ executable: false }` to produce a non-executable POSIX file, which
 * lets tests verify that `buildSourcePlugin` fixes permissions before running
 * the toolchain.
 *
 * Environment hooks let lock-coordination tests sequence concurrent builders
 * with explicit barriers instead of sleeps:
 *
 * - `FAKE_GO_INVOCATION_LOG`: append each invocation's arguments as one line to
 *   this file.
 * - `FAKE_GO_BUILD_BARRIER_FILE`: write this file when `go build` starts, so an
 *   orchestrator can observe that the builder holds the lock and is inside its
 *   build.
 * - `FAKE_GO_BUILD_RELEASE_FILE`: block `go build` until this file exists
 *   (bounded by a two-minute safety deadline).
 * - `FAKE_GO_BUILD_EXIT_CODE`: exit `go build` with this status instead of
 *   writing the output binary, simulating a failed compile.
 * - `FAKE_GO_BUILD_CACHE_OBJECT_COUNT`: write this many four-byte, old objects
 *   into `GOCACHE`, allowing post-build size maintenance to be tested.
 * - `FAKE_GO_BUILD_CACHE_MARKER_VALUE`: overwrite `GOCACHE/.ttsc-gc` during the
 *   build, so a caller can prove post-build maintenance replaces it.
 */
function createFakeGoBinary(
  root: string,
  opts: { executable?: boolean } = {},
): string {
  const script = fakeGoScript(root);
  fs.writeFileSync(
    script,
    [
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      "const args = process.argv.slice(2);",
      "if (process.env.FAKE_GO_INVOCATION_LOG) {",
      "  fs.appendFileSync(",
      "    process.env.FAKE_GO_INVOCATION_LOG,",
      '    args.join(" ") + "\\n",',
      '    "utf8",',
      "  );",
      "}",
      'if (args[0] === "version") {',
      '  console.log("go version fake");',
      "  process.exit(0);",
      "}",
      'if (args[0] === "env" && args[1] === "-json") {',
      "  const out = {};",
      "  for (const key of args.slice(2)) {",
      "    const fake = process.env[`FAKE_GO_ENV_${key}`];",
      "    const value = fake === undefined ? process.env[key] : fake;",
      "    if (value !== undefined) out[key] = value;",
      "  }",
      "  console.log(JSON.stringify(out));",
      "  process.exit(0);",
      "}",
      'if (args[0] === "mod" && args[1] === "edit" && args[2] === "-json") {',
      '  const goMod = fs.readFileSync(path.resolve(args[3] ?? "go.mod"), "utf8");',
      "  console.log(JSON.stringify(parseGoMod(goMod)));",
      "  process.exit(0);",
      "}",
      // `go mod edit -replace=old=new ...`, as Go applies each flag in order: the
      // directive for the replaced module is dropped and the new one added.
      'if (args[0] === "mod" && args[1] === "edit" && args.length > 2 && args.slice(2).every((flag) => flag.startsWith("-replace="))) {',
      '  const file = path.join(process.cwd(), "go.mod");',
      "  for (const flag of args.slice(2)) {",
      '    const spec = flag.slice("-replace=".length);',
      '    const split = spec.indexOf("=");',
      "    const old = spec.slice(0, split);",
      '    const module = old.split("@")[0];',
      '    const kept = fs.readFileSync(file, "utf8").split("\\n").filter((line) => {',
      "      const trimmed = line.trim();",
      '      return !(trimmed.startsWith("replace " + module + " ") || trimmed.startsWith("replace " + module + "@") || trimmed.startsWith(module + " ") || trimmed.startsWith(module + "@"));',
      "    });",
      '    fs.writeFileSync(file, kept.join("\\n") + "\\nreplace " + old + " => " + spec.slice(split + 1) + "\\n");',
      "  }",
      "  process.exit(0);",
      "}",
      // `go work use` sets the scratch workspace's `go` directive; a fake
      // toolchain has no version rule to apply, so it leaves the file as written.
      'if (args[0] === "work" && args[1] === "use") process.exit(0);',
      // `go list -find -e -json=...` as package selection asks it: one JSON
      // object per named directory, with its production Go files and the
      // package clause of the first, or Go's error for a directory without one.
      'if (args[0] === "list") {',
      '  for (const entry of args.slice(1).filter((arg) => !arg.startsWith("-"))) {',
      "    const dir = fs.realpathSync.native(path.resolve(process.cwd(), entry));",
      '    const files = fs.readdirSync(dir).filter((name) => name.endsWith(".go") && !name.endsWith("_test.go")).sort();',
      "    if (files.length === 0) {",
      "      console.log(JSON.stringify({ Dir: dir, Error: { Err: `no Go files in ${dir}` } }));",
      "      continue;",
      "    }",
      '    const clause = /^\\s*package\\s+(\\w+)/m.exec(fs.readFileSync(path.join(dir, files[0]), "utf8"));',
      "    console.log(JSON.stringify({ Dir: dir, Name: clause ? clause[1] : undefined, GoFiles: files }));",
      "  }",
      "  process.exit(0);",
      "}",
      'if (args[0] !== "build") {',
      '  console.error(`unexpected go command: ${args.join(" ")}`);',
      "  process.exit(1);",
      "}",
      "if (process.env.FAKE_GO_BUILD_BARRIER_FILE) {",
      "  fs.writeFileSync(",
      "    process.env.FAKE_GO_BUILD_BARRIER_FILE,",
      '    "building\\n",',
      '    "utf8",',
      "  );",
      "}",
      "if (process.env.FAKE_GO_BUILD_RELEASE_FILE) {",
      "  const releaseDeadline = Date.now() + 120000;",
      "  while (!fs.existsSync(process.env.FAKE_GO_BUILD_RELEASE_FILE)) {",
      "    if (Date.now() > releaseDeadline) {",
      '      console.error("fake go: FAKE_GO_BUILD_RELEASE_FILE never appeared");',
      "      process.exit(1);",
      "    }",
      "    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);",
      "  }",
      "}",
      "if (process.env.FAKE_GO_BUILD_CACHE_OBJECT_COUNT && process.env.GOCACHE) {",
      "  const count = Number(process.env.FAKE_GO_BUILD_CACHE_OBJECT_COUNT);",
      "  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);",
      "  for (let index = 0; index < count; index += 1) {",
      '    const bucket = index.toString(16).padStart(2, "0");',
      "    const file = path.join(process.env.GOCACHE, bucket, `fake-${index}`);",
      "    fs.mkdirSync(path.dirname(file), { recursive: true });",
      '    fs.writeFileSync(file, "data", "utf8");',
      "    fs.utimesSync(file, old, old);",
      "  }",
      "}",
      "if (process.env.FAKE_GO_BUILD_CACHE_MARKER_VALUE && process.env.GOCACHE) {",
      "  fs.mkdirSync(process.env.GOCACHE, { recursive: true });",
      "  fs.writeFileSync(",
      '    path.join(process.env.GOCACHE, ".ttsc-gc"),',
      '    process.env.FAKE_GO_BUILD_CACHE_MARKER_VALUE + "\\n",',
      '    "utf8",',
      "  );",
      "}",
      "if (process.env.FAKE_GO_BUILD_EXIT_CODE) {",
      '  console.error("fake go: build failed as directed by FAKE_GO_BUILD_EXIT_CODE");',
      "  process.exit(Number(process.env.FAKE_GO_BUILD_EXIT_CODE));",
      "}",
      "const required = [",
      '  "vendor/local/value.go",',
      '  "lib/helper.go",',
      '  "dist/generated.go",',
      '  "build/generated.go",',
      "];",
      "const missing = required.filter((file) =>",
      "  !fs.existsSync(path.join(process.cwd(), file)),",
      ");",
      "if (missing.length > 0) {",
      '  console.error(`missing copied source files: ${missing.join(", ")}`);',
      "  process.exit(1);",
      "}",
      'const outIndex = args.indexOf("-o");',
      "const out = outIndex >= 0 ? args[outIndex + 1] : null;",
      "if (!out) {",
      '  console.error("missing -o output path");',
      "  process.exit(1);",
      "}",
      "if (process.env.FAKE_GO_CAPTURE_ENV_FILE) {",
      "  fs.writeFileSync(",
      "    process.env.FAKE_GO_CAPTURE_ENV_FILE,",
      "    JSON.stringify({ GOCACHE: process.env.GOCACHE ?? null }),",
      "    'utf8',",
      "  );",
      "}",
      "fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });",
      'fs.writeFileSync(out, "fake plugin binary\\n", "utf8");',
      "process.exit(0);",
      "",
      "function parseGoMod(text) {",
      "  const out = {};",
      "  let block = null;",
      "  for (const raw of text.split(/\\r?\\n/)) {",
      "    const line = raw.replace(/\\/\\/.*$/, '').trim();",
      "    if (!line) continue;",
      "    if (line === ')') { block = null; continue; }",
      "    if (line === 'replace (') { block = 'replace'; continue; }",
      "    if (line.startsWith('module ')) out.Module = { Path: line.split(/\\s+/)[1] };",
      "    else if (line.startsWith('replace ')) addReplace(out, line.slice('replace '.length));",
      "    else if (block === 'replace') addReplace(out, line);",
      "  }",
      "  return out;",
      "}",
      "function addReplace(out, line) {",
      "  const fields = line.trim().split(/\\s+/);",
      "  const arrow = fields.indexOf('=>');",
      "  if (arrow < 1 || fields.length <= arrow + 1) return;",
      "  const old = { Path: fields[0] };",
      "  if (fields[1] && fields[1] !== '=>') old.Version = fields[1];",
      "  (out.Replace ??= []).push({ Old: old, New: { Path: fields[arrow + 1] } });",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  if (process.platform === "win32") {
    const command = path.join(root, "fake-go.cmd");
    fs.writeFileSync(
      command,
      `@echo off\r\n"${process.execPath}" "%~dp0fake-go.cjs" %*\r\n`,
      "utf8",
    );
    return command;
  }

  const command = path.join(root, "fake-go");
  fs.writeFileSync(
    command,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(script)} "$@"\n`,
    "utf8",
  );
  fs.chmodSync(command, opts.executable === false ? 0o644 : 0o755);
  return command;
}

/**
 * Return the Node.js script `createFakeGoBinary(root)` writes into `root`.
 *
 * A caller that runs the fake toolchain from its own Node.js process runs this
 * script with `process.execPath`, as the returned wrapper does. Running the
 * Windows `.cmd` wrapper takes a shell, and Node.js 24 prints a DEP0190 warning
 * carrying the process id to the stderr of a process that passes arguments to
 * one, where it becomes part of the `go version` output a compiler identity is
 * keyed on.
 */
function fakeGoScript(root: string): string {
  return path.join(root, "fake-go.cjs");
}

/**
 * Give a scripted Go fixture a stable local SDK and version observation. The
 * caller shares the returned environment across key and build actors. Without
 * it the scripted tool reports no `GOROOT`, and the loader then runs `go env`
 * and `go mod edit` again for every module file it reads.
 */
function fakeLocalGoEnvironment(root: string): Record<string, string> {
  const sdk = path.join(root, "fake-go-sdk");
  const version = "go1.26.0";
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(path.join(sdk, "VERSION"), `${version}\n`, "utf8");
  return {
    GOROOT: sdk,
    GOTOOLCHAIN: "local",
    GOENV: "off",
    FAKE_GO_ENV_GOVERSION: version,
  };
}

/**
 * Single-quotes a shell argument, escaping any embedded single quotes with the
 * `'\''` idiom. Used when embedding Node.js executable paths into POSIX shell
 * wrapper scripts.
 */
function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Captured output of one `buildSourcePlugin` child-process worker. */
interface ISourcePluginWorkerResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/**
 * Spawn the actual worker and settle ordinary results/errors only on close. A
 * separate deadline one second beyond the original native timeout reports an
 * unjoined operation, not successful termination. Callers must retain owned
 * inputs on that path; the original child timeout/primitive remain unchanged.
 */
function spawnNodeWorker(opts: {
  env?: Record<string, string>;
  observePid?: (pid: number) => void;
  script: string;
  timeoutMs?: number;
}): Promise<ISourcePluginWorkerResult> {
  return new Promise((resolve, reject) => {
    const child = child_process.spawn(process.execPath, [opts.script], {
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: opts.timeoutMs ?? 120_000,
      windowsHide: true,
    });
    if (child.pid !== undefined) opts.observePid?.(child.pid);
    let stdout = "";
    let stderr = "";
    let workerError: unknown;
    const joinDeadline = setTimeout(
      () => {
        reject(
          new AggregateError(
            workerError === undefined ? [] : [workerError],
            "Source-plugin worker close was not joined after its timeout",
          ),
        );
      },
      (opts.timeoutMs ?? 120_000) + 1_000,
    );
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      workerError = error;
    });
    child.on("close", (status, signal) => {
      clearTimeout(joinDeadline);
      if (workerError !== undefined) reject(workerError);
      else resolve({ status, signal, stdout, stderr });
    });
  });
}

/** Absolute path to one built source-plugin module used by workers. */
function sourceBuildLibraryPath(module: string): string {
  return path.join(
    TestProject.WORKSPACE_ROOT,
    "packages",
    "ttsc",
    "lib",
    "plugin",
    "internal",
    "source",
    `${module}.js`,
  );
}

/**
 * Writes a CommonJS runner script that calls the workspace-built
 * `buildSourcePlugin` with the given fixed inputs and returns the script's
 * path. Lock-coordination tests spawn this script as a real holder and a real
 * waiter process for the same cache key; per-role behavior is injected only
 * through the `FAKE_GO_BUILD_*` environment hooks of `createFakeGoBinary`.
 *
 * The runner prints the built (or reused) binary path on stdout and exits 0; a
 * build failure prints the error message on stderr and exits 1.
 */
function createSourcePluginWorkerScript(opts: {
  cacheDir: string;
  pluginName: string;
  root: string;
  source: string;
}): string {
  const libraryPath = sourceBuildLibraryPath("buildSourcePlugin");
  const script = path.join(opts.root, "build-source-plugin-worker.cjs");
  fs.writeFileSync(
    script,
    [
      `const { buildSourcePlugin } = require(${JSON.stringify(libraryPath)});`,
      "try {",
      "  const binary = buildSourcePlugin({",
      `    baseDir: ${JSON.stringify(opts.root)},`,
      `    cacheDir: ${JSON.stringify(opts.cacheDir)},`,
      "    overlayDirs: [],",
      `    pluginName: ${JSON.stringify(opts.pluginName)},`,
      "    quiet: false,",
      `    source: ${JSON.stringify(opts.source)},`,
      '    ttscVersion: "1.0.0",',
      '    tsgoVersion: "7.0.0-dev",',
      "  });",
      '  process.stdout.write(binary + "\\n");',
      "} catch (error) {",
      "  process.stderr.write(",
      '    String((error && error.message) || error) + "\\n",',
      "  );",
      "  process.exitCode = 1;",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );
  return script;
}

/**
 * Spawns the actual built-source worker and resolves its result on direct
 * close, preserving child-local environment overlays. The original two-minute
 * native timeout still requests termination; the separate close deadline may
 * reject with unknown ownership and does not certify a successful kill or
 * arbitrary descendant join. Callers must retain unresolved inputs.
 */
function spawnSourcePluginWorker(opts: {
  env?: Record<string, string>;
  goBinary: string;
  observePid?: (pid: number) => void;
  script: string;
}): Promise<ISourcePluginWorkerResult> {
  return spawnNodeWorker({
    env: {
      TTSC_GO_BINARY: opts.goBinary,
      ...opts.env,
    },
    observePid: opts.observePid,
    script: opts.script,
  });
}

/** Wait for the second process to publish a fence for the held generation. */
async function waitForSourcePluginWaiter(opts: {
  project: string;
  cache: string;
  holderPid: number | undefined;
  waiterPid: number | undefined;
}): Promise<void> {
  assert.ok(opts.holderPid && opts.waiterPid);
  assert.notEqual(opts.holderPid, opts.waiterPid);
  const { pluginRoot } = resolveSourceBuildCachePaths(opts.project, opts.cache);
  const {
    PLUGIN_BUILD_LOCK_CURRENT_DIR: currentName,
    PLUGIN_BUILD_LOCK_GENERATION_FILE: generationName,
    PLUGIN_BUILD_LOCK_OBSERVERS_DIR: observersName,
    PLUGIN_BUILD_LOCK_OWNER_FILE: ownerName,
  } = PluginBuildLockProtocol;
  const currentGenerations = fs
    .readdirSync(pluginRoot)
    .map((entry) => path.join(pluginRoot, entry, currentName))
    .filter(fs.existsSync);
  assert.equal(
    currentGenerations.length,
    1,
    "expected one held plugin generation",
  );
  const current = currentGenerations[0]!;
  const generationFile = path.join(current, generationName);
  const generation = fs.readFileSync(generationFile, "utf8").trim();
  assert.match(generation, /^[0-9a-f]{32}$/);
  const owner = JSON.parse(
    fs.readFileSync(path.join(current, ownerName), "utf8"),
  );
  assert.equal(owner.pid, opts.holderPid);
  assert.equal(owner.generation, generation);
  const observers = path.join(current, observersName);
  await waitForCondition(
    () =>
      fs.existsSync(observers) &&
      fs.readdirSync(observers).some((entry) => {
        const receipt = JSON.parse(
          fs.readFileSync(path.join(observers, entry, ownerName), "utf8"),
        );
        return receipt.pid === opts.waiterPid;
      }),
    `waiter ${opts.waiterPid} to observe held generation ${generation}`,
  );
  assert.equal(fs.readFileSync(generationFile, "utf8").trim(), generation);
}

/**
 * Polls `predicate` every 25 ms until it holds, failing with `description`
 * after `timeoutMs` (default one minute). This is observation of an explicit
 * barrier another process definitely produces, not a timing assumption: the
 * caller's correctness never depends on how long the wait took.
 */
async function waitForCondition(
  predicate: () => boolean,
  description: string,
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

export {
  acquirePluginBuildLock,
  assert,
  autoQuoteGoModToken,
  buildSourcePlugin,
  child_process,
  computeCacheKey,
  createFakeGoBinary,
  ensureExecutableGoToolchain,
  fakeGoScript,
  fakeLocalGoEnvironment,
  createSourcePluginWorkerScript,
  formatDuration,
  formatGoWorkPath,
  fs,
  inspectPluginBuildLock,
  os,
  path,
  pruneCacheFileRoot,
  prunePluginCacheRoot,
  pruneGoBuildCacheRoot,
  reclaimPluginBuildLock,
  recordCacheFileUse,
  releasePluginBuildLock,
  resolvePluginCacheRoot,
  resolveSourceBuildCachePaths,
  shellQuote,
  spawnNodeWorker,
  sourceBuildLibraryPath,
  spawnSourcePluginWorker,
  waitForSourcePluginWaiter,
  SourceBuildCacheLayout,
  waitForCondition,
  waitForPluginBinary,
  withGoBuildCacheLease,
};
