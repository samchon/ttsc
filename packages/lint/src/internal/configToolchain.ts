import { type SpawnSyncOptions, spawnSync } from "node:child_process";
import fs from "node:fs";
import nodeModule, { createRequire } from "node:module";
import path from "node:path";
import { resolveTsgo } from "ttsc/binary";
import { OwnedTempDirectory } from "ttsc/internal/owned-temp";
import { nearestPackageType } from "ttsc/tsconfig";

import { beginLintTrace } from "./lintTrace";

/**
 * Pure-TypeScript spawn option subset forwarded to `LintConfigHost.run` so
 * emitted `@ttsc/lint` declaration files never require `@types/node`.
 *
 * @evidence contracts/common.md#principled-implementation Declares only the spawnSync fields used by isolated lint config evaluation without referencing NodeJS or node:child_process types in public .d.ts files.
 * @evidence contracts/common.md#clear-and-simple-design Small structural record assignable to Node's SpawnSyncOptions inside the default host.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Avoids leaking ambient NodeJS namespaces into consumer projects that omit @types/node.
 * @evidence contracts/common.md#meaningful-documentation Prose explains why a pure-TS option subset replaces SpawnSyncOptions in exported declarations.
 */
export type LintConfigSpawnOptions = {
  cwd?: string;
  encoding?: "utf8";
  env?: Readonly<Record<string, string | undefined>>;
  maxBuffer?: number;
  stdio?: unknown;
  timeout?: number;
  windowsHide?: boolean;
};

/**
 * What an evaluation takes from the process that asks for it.
 *
 * @evidence contracts/common.md#principled-implementation Injects process env, executable path, platform, registerHooks capability, call-scoped probe memo and spawnSync edge so isolated config evaluation is testable without spawning OS processes.
 * @evidence contracts/common.md#clear-and-simple-design Single host interface shared by default runtime execution and unit test doubles.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Avoids monkey-patching child_process or process globals and avoids leaking NodeJS types into consumer .d.ts files.
 * @evidence contracts/common.md#meaningful-documentation Field docs state in-process registerHooks fast path and call-scoped probe memoization.
 */
export type LintConfigHost = {
  env: Readonly<Record<string, string | undefined>>;
  execPath: string;
  /**
   * True when `execPath` is this Node process and already exposes
   * `module.registerHooks`.
   */
  inProcessRegisterHooks?: boolean;
  platform: string;
  /**
   * Call-scoped probe memo shared across typed `extends` bases of one
   * descriptor load.
   */
  probeCache?: Map<string, string | null>;
  /**
   * Executes one isolated subprocess step (compiler listing, Node capability
   * probe, or ttsx config evaluation) and returns its process result.
   *
   * @evidence contracts/common.md#principled-implementation Abstracts synchronous subprocess execution so production uses spawnSync while unit tests inject deterministic responses.
   * @evidence contracts/common.md#clear-and-simple-design Single callback edge carrying command, args, options and settled pid/status/signal/stdout.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Keeps child_process types private so emitted declarations compile without @types/node.
   * @evidence contracts/common.md#meaningful-documentation Prose names the subprocess steps executed through this edge.
   */
  run: (
    command: string,
    args: readonly string[],
    options: LintConfigSpawnOptions,
  ) => {
    error?: Error;
    pid: number;
    signal: string | null;
    status: number | null;
    stdout: string | Uint8Array | null;
  };
};

/**
 * Constructs the default host interface backed by the current Node process.
 *
 * @evidence contracts/common.md#principled-implementation Captures process env, execPath, platform, in-process registerHooks capability and a fresh per-call probeCache without sharing state across descriptor calls.
 * @evidence contracts/common.md#clear-and-simple-design One factory builds the production LintConfigHost with zero module-level mutable state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Probes registerHooks capability directly on node:module without caching across processes.
 * @evidence contracts/common.md#meaningful-documentation Prose describes the default host bindings.
 */
export function defaultLintConfigHost(): LintConfigHost {
  return {
    env: process.env,
    execPath: process.execPath,
    inProcessRegisterHooks:
      typeof (globalThis as { Bun?: unknown }).Bun !== "object" &&
      typeof (nodeModule as { registerHooks?: unknown }).registerHooks ===
        "function",
    platform: process.platform,
    probeCache: new Map<string, string | null>(),
    run: (command, args, options) =>
      spawnSync(command, args, options as SpawnSyncOptions),
  };
}

/**
 * Lists local project source files included by the ephemeral loader tsconfig so
 * failed config evaluations can name the files that repair them.
 *
 * @evidence contracts/common.md#principled-implementation Runs tsgo --listFilesOnly and keeps only existing non-declaration, non-node_modules files other than the generated loader itself.
 * @evidence contracts/common.md#clear-and-simple-design Returns an empty array when no tsgo binary is available so caller failure handling remains intact.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Filters compiler output by absolute paths and excludes generated bootstrap and installed packages without guessing filenames.
 * @evidence contracts/common.md#meaningful-documentation Prose explains source filtering and absent-compiler fallback.
 */
export function listProjectSources(
  host: LintConfigHost,
  tsgoBinary: string | undefined,
  project: {
    cwd: string;
    env: Readonly<Record<string, string | undefined>>;
    loaderPath: string;
    tsconfigPath: string;
  },
): string[] {
  if (tsgoBinary === undefined) return [];
  const { stdout } = runTraced(
    host,
    "lint-config-project-listing",
    tsgoBinary,
    ["--project", project.tsconfigPath, "--pretty", "false", "--listFilesOnly"],
    {
      cwd: project.cwd,
      env: project.env,
      encoding: "utf8",
      maxBuffer: Infinity,
      windowsHide: true,
    },
  );
  return String(stdout ?? "")
    .split(/\r?\n/)
    .filter((line) => path.isAbsolute(line))
    .map((line) => path.resolve(line))
    .filter(
      (file) =>
        file !== project.loaderPath &&
        !/[\\/]node_modules[\\/]/.test(file) &&
        !/\.d\.(?:[^\\/]+\.)?[cm]?ts$/.test(file) &&
        fs.existsSync(file),
    );
}

/**
 * The loader tsconfig's `module` for a given config file: the module kind Node
 * would give the file itself.
 *
 * @evidence contracts/common.md#principled-implementation Honors explicit .cjs/.cts/.mjs/.mts extensions via ESNext and delegates ambiguous .ts/.tsx/.js files to ttsc's nearestPackageType owner.
 * @evidence contracts/common.md#clear-and-simple-design Small pure helper separating extension checks from package-scope lookup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Delegates package-scope lookup to ttsc/tsconfig instead of duplicating package.json walks.
 * @evidence contracts/common.md#meaningful-documentation Prose explains extension precedence and package-type alignment with tsgo.
 */
export function configModuleOption(configPath: string): string {
  const extension = path.extname(configPath).toLowerCase();
  if (extension !== ".ts" && extension !== ".tsx" && extension !== ".js") {
    return "ESNext";
  }
  return nearestPackageType(configPath) === "commonjs" ? "CommonJS" : "ESNext";
}

/**
 * Links the nearest `node_modules` directory into an ephemeral loader folder so
 * isolated config evaluation resolves project packages.
 *
 * @evidence contracts/common.md#principled-implementation Creates a junction symlink when nodeModules is present and treats EEXIST as idempotent while surfacing other filesystem failures.
 * @evidence contracts/common.md#clear-and-simple-design Accepts the pre-resolved nodeModules path so callers avoid walking ancestors multiple times.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never swallows non-EEXIST symlink errors.
 * @evidence contracts/common.md#meaningful-documentation Prose states purpose and idempotency.
 */
export function linkNearestNodeModules(
  tempDir: string,
  nodeModules: string | undefined,
): void {
  if (!nodeModules) return;
  const link = path.join(tempDir, "node_modules");
  try {
    fs.symlinkSync(nodeModules, link, "junction");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST") {
      throw new Error(
        `@ttsc/lint: failed to link node_modules from ${nodeModules}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

/**
 * Builds the child environment for isolated Node config evaluation, disabling
 * inherited descriptor input tracing and prepending `nodeModules` to
 * `NODE_PATH`.
 *
 * @evidence contracts/common.md#principled-implementation Clones inherited env without mutating it, sets TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE=0 and prepends resolved nodeModules to NODE_PATH.
 * @evidence contracts/common.md#clear-and-simple-design Pure env-construction helper accepting the already-resolved nodeModules path.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never mutates process.env or the caller's inherited object.
 * @evidence contracts/common.md#meaningful-documentation Prose states descriptor-channel isolation and NODE_PATH prepending.
 */
export function nodeConfigLoaderEnv(
  nodeModules: string | undefined,
  inherited: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...inherited };
  // This child reports the config's actual dependency graph through its own
  // result envelope. An inherited descriptor channel would also record this
  // evaluator's disposable bootstrap and its ambient package-scope probes.
  env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE = "0";
  const parts: string[] = [];
  if (nodeModules) parts.push(nodeModules);
  if (env.NODE_PATH) parts.push(env.NODE_PATH);
  if (parts.length > 0) {
    env.NODE_PATH = parts.join(path.delimiter);
  }
  return env;
}

/**
 * The files from which the evaluator's launcher and compiler are looked up.
 *
 * @evidence contracts/common.md#principled-implementation Orders configPath, projectRoot/package.json and descriptor dirname identically to native Anchors precedence.
 * @evidence contracts/common.md#clear-and-simple-design Single anchor-order helper shared by resolveConfigTsgo and resolveTtsxLauncher.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses caller-supplied paths without hardcoded workspace layouts.
 * @evidence contracts/common.md#meaningful-documentation Prose explains anchor precedence.
 */
export function configToolAnchors(
  configPath: string,
  context: { projectRoot: string; dirname: string },
): string[] {
  return [
    configPath,
    path.join(context.projectRoot, "package.json"),
    context.dirname,
  ];
}

/**
 * The native TypeScript compiler the config evaluator must run.
 *
 * @evidence contracts/common.md#principled-implementation Honors explicit TTSC_TSGO_BINARY first, then resolves tsgo through ttsc/binary from each anchor in order.
 * @evidence contracts/common.md#clear-and-simple-design Delegates native compiler selection to ttsc/binary rather than duplicating platform binary lookup.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns undefined when unresolved so the child process surfaces the genuine missing-compiler error.
 * @evidence contracts/common.md#meaningful-documentation Prose states override precedence and anchor fallback.
 */
export function resolveConfigTsgo(
  anchors: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const explicit = env.TTSC_TSGO_BINARY?.trim();
  if (explicit) return explicit;
  for (const anchor of anchors) {
    const binary = tsgoBinaryFrom(anchor);
    if (binary !== undefined) return binary;
  }
  return undefined;
}

function tsgoBinaryFrom(anchor: string): string | undefined {
  try {
    return resolveTsgo({ cwd: path.dirname(anchor), env: {} }).binary;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the isolated config evaluator launcher from the supplied anchors.
 *
 * @evidence contracts/common.md#principled-implementation Honors explicit TTSC_TTSX_BINARY first, then locates ttsc/package.json from each anchor before falling back to bare ttsx on PATH.
 * @evidence contracts/common.md#clear-and-simple-design Reuses createRequire anchored at each candidate and its unscoped node_modules fallback.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Verifies the launcher file exists before selecting an anchor result.
 * @evidence contracts/common.md#meaningful-documentation Prose states override precedence and PATH fallback.
 */
export function resolveTtsxLauncher(
  anchors: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string {
  const explicit = env.TTSC_TTSX_BINARY?.trim();
  if (explicit) return explicit;
  for (const anchor of anchors) {
    const launcher = ttsxLauncherFrom(anchor);
    if (launcher !== undefined) return launcher;
  }
  return "ttsx";
}

function ttsxLauncherFrom(anchor: string): string | undefined {
  const unscoped = path.join(path.dirname(anchor), "node_modules", "ttsx.js");
  for (const issuer of [anchor, unscoped])
    try {
      const manifest = createRequire(issuer).resolve("ttsc/package.json");
      const launcher = path.join(
        path.dirname(manifest),
        "lib",
        "launcher",
        "ttsx.js",
      );
      if (fs.existsSync(launcher)) return launcher;
    } catch {
      // This anchor cannot see ttsc; the caller tries the next one.
    }
  return undefined;
}

/**
 * Runs one process of an evaluation and leaves its start and its end in the
 * lint trace, under the name of the step that asked for it.
 *
 * @evidence contracts/common.md#principled-implementation Delegates directly to host.run when tracing is disabled; when enabled, records attempt and actual exit/error outcomes without altering return values or thrown errors.
 * @evidence contracts/common.md#clear-and-simple-design Single traced spawnSync wrapper shared by project listing, runtime probes and config execution.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never fabricates process starts or suppresses thrown errors.
 * @evidence contracts/common.md#meaningful-documentation Prose explains opt-in trace recording.
 */
export function runTraced(
  host: LintConfigHost,
  owner: string,
  command: string,
  args: readonly string[],
  options: LintConfigSpawnOptions,
): ReturnType<LintConfigHost["run"]> {
  const observation = beginLintTrace(host.env.TTSC_E2E_TRACE);
  if (observation === undefined) return host.run(command, args, options);
  const attempt = {
    argv: [command, ...args],
    cwd: options.cwd,
    cwdInherited: false,
    startLowerBound: new Date().toISOString(),
    owner,
  };
  const ended = (result: Record<string, unknown>): void =>
    observation.record("process-result", {
      ...attempt,
      ...result,
      startUpperBound: new Date().toISOString(),
      method: "spawnSync",
    });
  observation.record("process-attempt", { pid: 0, ...attempt });
  try {
    const result = host.run(command, args, options);
    ended({
      pid: result.pid > 0 ? result.pid : 0,
      started: result.pid > 0,
      exitObserved: result.status !== null || result.signal !== null,
      status: result.status,
      signal: result.signal,
      error: result.error?.message,
    });
    return result;
  } catch (error) {
    ended({
      pid: 0,
      started: false,
      exitObserved: false,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

/**
 * Select the Node interpreter required by the isolated checked evaluator.
 *
 * @evidence contracts/common.md#principled-implementation Passes native launchers straight through, reuses the in-process Node binary when module.registerHooks is confirmed on host.execPath, and otherwise probes candidates once per call-scoped probeCache.
 * @evidence contracts/common.md#clear-and-simple-design Encapsulates JS launcher Node-capability discovery with zero cross-call global caching.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Never assumes Bun or a bare command name supports module.registerHooks without verification.
 * @evidence contracts/common.md#meaningful-documentation Prose states native passthrough, in-process fast path and call-scoped probing.
 */
export function ttsxThroughNodeIfNeeded(
  binary: string,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  host: LintConfigHost,
): {
  binary: string;
  prefix: string[];
} {
  const ext = path.extname(binary).toLowerCase();
  if (![".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"].includes(ext)) {
    return { binary, prefix: [] };
  }
  const explicit =
    host.platform === "win32"
      ? Object.entries(env).find(
          ([key]) => key.toUpperCase() === "TTSC_NODE_BINARY",
        )?.[1]
      : env.TTSC_NODE_BINARY;
  const seen = new Set<string>();
  const args = [
    "-e",
    'process.stdout.write(JSON.stringify({bun:typeof globalThis.Bun === "object",registerHooks:typeof require("node:module").registerHooks === "function",executable:process.execPath}))',
  ];
  for (const candidate of [explicit, host.execPath, "node"]) {
    if (!candidate?.trim() || seen.has(candidate)) continue;
    seen.add(candidate);
    if (
      candidate === host.execPath &&
      host.inProcessRegisterHooks === true &&
      path.isAbsolute(candidate)
    ) {
      return { binary: candidate, prefix: [binary] };
    }
    if (host.probeCache?.has(candidate)) {
      const cached = host.probeCache.get(candidate);
      if (cached !== null && cached !== undefined) {
        return { binary: cached, prefix: [binary] };
      }
      continue;
    }
    const result = runTraced(
      host,
      "lint-config-node-runtime-probe",
      candidate,
      args,
      {
        cwd,
        env,
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 64 * 1024,
        windowsHide: true,
      },
    );
    if (result.status !== 0) {
      host.probeCache?.set(candidate, null);
      continue;
    }
    try {
      const actual = JSON.parse(String(result.stdout)) as {
        bun?: unknown;
        registerHooks?: unknown;
        executable?: unknown;
      };
      if (
        actual.bun === false &&
        actual.registerHooks === true &&
        typeof actual.executable === "string" &&
        path.isAbsolute(actual.executable)
      ) {
        host.probeCache?.set(candidate, actual.executable);
        return { binary: actual.executable, prefix: [binary] };
      }
    } catch {
      // An incompatible candidate did not report the required Node capability.
    }
    host.probeCache?.set(candidate, null);
  }
  throw new Error(
    "@ttsc/lint: isolated config evaluation requires Node.js with module.registerHooks; no compatible interpreter was found",
  );
}

/**
 * Remove an evaluation temp directory and drop its `OwnedTempDirectory` renewal
 * claim without letting cleanup replace a result.
 *
 * @evidence contracts/common.md#principled-implementation Delegates recursive removal and RenewedClaim deregistration to OwnedTempDirectory.release so finally cleanup never leaks claims or masks evaluation results.
 * @evidence contracts/common.md#clear-and-simple-design Single cleanup helper forwarding to OwnedTempDirectory.release.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only releases the caller-owned temp directory passed in.
 * @evidence contracts/common.md#meaningful-documentation Prose explains claim release and best-effort cleanup in finally.
 */
export function removeEvaluationTempDir(directory: string): void {
  OwnedTempDirectory.release(directory);
}
