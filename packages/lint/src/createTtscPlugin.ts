import { Buffer } from "node:buffer";
import { type SpawnSyncOptions, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import nodeModule, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveTsgo } from "ttsc/binary";
import { systemTempOutsideProject } from "ttsc/internal/system-temp";
import { ConfigJsonText } from "ttsc/tsconfig";

import {
  type ConfigEnvironment,
  digestConfigEnvironment,
  mergeConfigEnvironments,
  normalizeConfigEnvironment,
} from "./internal/configEnvironment";
import {
  configEvaluatorProcessFailure,
  readConfigEvaluatorFailure,
  withHostInputs,
} from "./internal/configEvaluatorFailure";
import { createConfigLoaderTempDirectory } from "./internal/createConfigLoaderTempDirectory";
import { findNearestNodeModules } from "./internal/findNearestNodeModules";
import { beginLintTrace } from "./internal/lintTrace";
import { normalizeContributors } from "./internal/normalizeContributors";
import { pruneConfigCache } from "./internal/pruneConfigCache";
import type { ITtscLintPluginConfig } from "./structures";

/** A resolved contributor: Go sub-package name + absolute source directory. */
type TtscPluginContributor = {
  name: string;
  source: string;
};

/** Descriptor shape returned to ttsc's plugin builder by the factory. */
type TtscPluginDescriptor = {
  capabilities?: {
    checkIncrementalState?: true;
    checkObservations?: true;
    compilerArgsCwd?: true;
    diagnosticsTiming?: boolean;
    environmentInputs?: true;
    graphNodes?: boolean;
    lsp?: boolean;
    projectContextArgs?: boolean;
    projectDiagnostics?: boolean;
    projectInputs?: boolean;
    residentCheck?: boolean;
    residentCheckCandidates?: boolean;
    residentCheckProjects?: boolean;
    threadingArgs?: boolean;
    workspaceProjectChecks?: true;
  };
  contributors?: TtscPluginContributor[];
  hostInputHashes?: Record<string, string | null>;
  hostInputRealpaths?: Record<string, string | null>;
  hostInputs?: string[];
  linkedCheckSource?: string;
  name: string;
  reportsTypeScriptDiagnostics?: boolean;
  source: string;
  stage?: "check" | "transform";
};

/**
 * Context object injected by ttsc into every plugin factory call. The generic
 * `TConfig` is the tsconfig plugin entry shape.
 */
type TtscPluginFactoryContext<TConfig> = {
  binary: string;
  cwd: string;

  /** This descriptor's own directory — the ESM-safe replacement for `__dirname`. */
  dirname: string;

  /** This descriptor's own path — the ESM-safe replacement for `__filename`. */
  filename: string;

  plugin: TConfig;

  /**
   * Caller-declared anchor for plugin config-file discovery, present when the
   * embedder compiles through a generated tsconfig outside the project (see
   * `ITtscPluginFactoryContext.pluginConfigDir`).
   */
  pluginConfigDir?: string;

  projectRoot: string;
  tsconfig: string;
};

// Namespace becomes the rule-name prefix (`<ns>/<rule>`). Mirrors ESLint
// plugin namespace conventions: lowercase ASCII, digits, hyphens, and
// underscores; leading character must be alphabetic so the prefix never
// collides with a rule name that itself starts with a digit. Hyphens
// are encoded into underscores for the Go sub-package name (see
// `goSubpackageName`); the user-facing prefix keeps the original form.
const NAMESPACE_PATTERN = /^[a-z][a-z0-9_-]*$/;

const LINT_CONFIG_FILENAMES = [
  "lint.config.json",
  "lint.config.js",
  "lint.config.mjs",
  "lint.config.cjs",
  "lint.config.ts",
  "lint.config.mts",
  "lint.config.cts",
  "ttsc-lint.config.json",
  "ttsc-lint.config.js",
  "ttsc-lint.config.mjs",
  "ttsc-lint.config.cjs",
  "ttsc-lint.config.ts",
  "ttsc-lint.config.mts",
  "ttsc-lint.config.cts",
];

/**
 * Tsconfig plugin-entry keys owned by the ttsc host framework. They are
 * accepted alongside the single lint-specific `configFile` key; every other key
 * is rejected so a stale inline option (`rules`, `format`, `extends`, legacy
 * `config`, `plugins`) surfaces as a clear migration error instead of being
 * silently ignored. Mirrors `@ttsc/banner` and `@ttsc/strip`.
 */
const FRAMEWORK_KEYS = new Set<string>(["enabled", "transform"]);

/**
 * Plugin descriptor factory consumed by ttsc package discovery.
 *
 * Contributor lint plugins come from one place: the project's lint config file
 * (`lint.config.{ts,cts,mts,js,cjs,mjs,json}` or `ttsc-lint.config.*`). The
 * tsconfig plugin entry carries no rule or plugin surface — it optionally names
 * the config file via `configFile`, otherwise the file is discovered by walking
 * upward from the tsconfig directory (or from the caller-declared
 * `pluginConfigDir` when the resolved tsconfig is a generated wrapper in a temp
 * directory).
 *
 * The factory locates the config file and evaluates contributor-bearing configs
 * in an isolated ttsx process. JSON without plugins or an extends chain needs
 * no evaluator. The extractor reads plugin maps from the resolved config and
 * its bases and forwards contributor Go sources to the descriptor's
 * `contributors` field. Its dependency envelope owns config observations; the
 * child's bootstrap does not inherit the parent descriptor's observation
 * channel. A file whose digest is the directory marker stays watched without a
 * host hash. An error carries the files whose repair can end it in its own
 * `hostInputs`, so that a watch does not wait for the config alone.
 *
 * @evidence contracts/common.md#principled-implementation Entry validation and config-origin discovery resolve registered contributor sources and observed inputs before constructing the check-stage descriptor with supported capabilities.
 * @evidence contracts/common.md#clear-and-simple-design The exported factory composes validation, discovery and descriptor construction; helpers own module loading and dependency fingerprints separately.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contributors use the supported Go-source extension boundary and config-file schema; no foreign method replacement or fixture-specific descriptor is installed.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain config origins, evaluator formats and contributor forwarding; separated prose and tags follow documentation guidance.
 */
export default function createTtscPlugin(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
): TtscPluginDescriptor {
  const host = defaultLintConfigHost();
  return describeLintPlugin(context, {
    cached: !process.env.TTSC_LINT_DISABLE_CONFIG_CACHE,
    evaluate: (configPath, chain) =>
      evaluateConfigWithTtsx(context, configPath, chain, host),
  });
}

/**
 * The factory with its config reader and evaluator supplied together.
 *
 * Discovery reads the selected config once. The same bytes decide the host
 * digest, the JSON shortcut and the lookup key (#3467). The evaluator records
 * its own dependencies, which are checked again before caching its answer.
 *
 * @evidence contracts/common.md#principled-implementation A single reading keeps the JSON decision consistent with the descriptor's digest. Evaluated configs also require fresh dependency proofs for reuse.
 * @evidence contracts/common.md#clear-and-simple-design The evaluator supplies the config reads and execution. The default export uses the filesystem and an isolated ttsx run.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A supplied answer passes the same validation, cache and freshness checks as a ttsx result; no branch recognizes a test.
 * @evidence contracts/common.md#meaningful-documentation The comment distinguishes the shared discovery read from the later validation of evaluator results.
 */
export function describeLintPlugin(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
  evaluator: LintConfigEvaluator,
): TtscPluginDescriptor {
  rejectUnsupportedEntryKeys(context.plugin);
  const resolvedConfig = resolveConfigFileContributors(context, evaluator);
  // Build the descriptor without a `contributors` key when none were
  // declared, so consumers (and the existing key-shape regression
  // tests) see the same surface as before this feature shipped.
  const descriptor: TtscPluginDescriptor = {
    capabilities: {
      checkIncrementalState: true,
      checkObservations: true,
      compilerArgsCwd: true,
      diagnosticsTiming: true,
      // Rules read the environment only through the host's recorded reads
      // (the browserslist variables), which every check observation lists,
      // and ttsc's own variables and `NODE_PATH`, which key a runtime build
      // already (samchon/ttsc#1855, samchon/ttsc#1856). The variables that an
      // executable lint config asks for by name are listed too. A config that
      // copies the environment and one that reads it in native code depend on
      // more than the list holds, and `ttsx --no-cache` is their opt-out.
      environmentInputs: true,
      graphNodes: true,
      lsp: true,
      projectContextArgs: true,
      projectDiagnostics: true,
      projectInputs: true,
      residentCheck: true,
      residentCheckCandidates: true,
      residentCheckProjects: true,
      threadingArgs: true,
      workspaceProjectChecks: true,
    },
    hostInputHashes: resolvedConfig.hostInputHashes,
    hostInputRealpaths: resolvedConfig.hostInputRealpaths,
    hostInputs: resolvedConfig.hostInputs,
    name: "@ttsc/lint",
    linkedCheckSource: path.resolve(context.dirname, "..", "_linked"),
    reportsTypeScriptDiagnostics: true,
    // `context.dirname` is this descriptor's own directory in every load mode —
    // the ESM-safe replacement for `__dirname`, which is undefined when ttsc
    // loads a descriptor as `.ts` source or ESM.
    source: path.resolve(context.dirname, "..", "plugin"),
    stage: "check",
  };
  if (resolvedConfig.contributors.length > 0) {
    descriptor.contributors = resolvedConfig.contributors;
  }
  return descriptor;
}

// ────────────────────────────────────────────────────────────────────────────
// lint.config.* discovery + evaluation
// ────────────────────────────────────────────────────────────────────────────

/** Plugin entries observed in a lint config file, normalized per file. */
type ConfigPluginEntry = { namespace: string; source: string };

/** One recorded input, in the shape the native host stores and validates. */
type ConfigDependencyFingerprint = {
  digest: string;
  /**
   * The names a resolver probes in a directory, with the digest of each. They
   * alone decide whether such a directory still holds; without them its whole
   * listing does.
   */
  entries?: Record<string, string>;
  identityStable: boolean;
  kind: "directory" | "entry" | "file" | "optional-file";
  path: string;
  realpath: string | null;
  scope: "cache" | "watch";
};

type ConfigPluginEvaluation = {
  dependencies: ConfigDependencyFingerprint[];
  entries: ConfigPluginEntry[];
  environment: ConfigEnvironment;
};

/**
 * What one evaluation of a config returns before validation. A typed base has a
 * project of its own, so its entry asks for another evaluation.
 */
type LintConfigEvaluatorResult = {
  dependencies?: ConfigDependencyFingerprint[];
  entries?: (ConfigPluginEntry | { configFile: string; chain: string[] })[];
  environment?: ConfigEnvironment;
  value?: Record<string, unknown>;
};

/**
 * Where the answers for a descriptor come from. The declarations of this
 * package show it, so its types need no Node types in consumer projects.
 */
type LintConfigEvaluator = {
  /**
   * Whether an answer may come from the config cache and be kept there. The Go
   * sidecar has the same opt-out, `TTSC_LINT_DISABLE_CONFIG_CACHE`.
   */
  cached: boolean;

  /**
   * The environment that decides whether a kept answer still holds. Without it,
   * that is the one of this process.
   */
  env?: Readonly<Record<string, string | undefined>>;

  /** Reads the entry config, by default from the disk. */
  readConfig?: (file: string) => Uint8Array;

  /** Evaluates a config whose `extends` chain so far is `chain`, itself last. */
  evaluate: (
    configPath: string,
    chain: readonly string[],
  ) => LintConfigEvaluatorResult;
};

/** What an evaluation takes from the process that asks for it. */
type LintConfigHost = {
  env: NodeJS.ProcessEnv;
  execPath: string;
  /**
   * True when `execPath` is this Node process and already exposes
   * `module.registerHooks`.
   */
  inProcessRegisterHooks?: boolean;
  platform: NodeJS.Platform;
  /**
   * Call-scoped probe memo shared across typed `extends` bases of one
   * descriptor load.
   */
  probeCache?: Map<string, string | null>;
  run: (
    command: string,
    args: readonly string[],
    options: SpawnSyncOptions,
  ) => {
    error?: Error;
    pid: number;
    signal: NodeJS.Signals | null;
    status: number | null;
    stdout: string | Buffer | null;
  };
};

function defaultLintConfigHost(): LintConfigHost {
  return {
    env: process.env,
    execPath: process.execPath,
    inProcessRegisterHooks:
      typeof (globalThis as { Bun?: unknown }).Bun !== "object" &&
      typeof (nodeModule as { registerHooks?: unknown }).registerHooks ===
        "function",
    platform: process.platform,
    probeCache: new Map<string, string | null>(),
    run: (command, args, options) => spawnSync(command, args, options),
  };
}

/**
 * Resolves the contributor lint plugins declared in the project's lint config
 * file.
 *
 * - When the tsconfig plugin entry sets `configFile`, that exact file is loaded
 *   (relative paths resolve against the tsconfig directory, or against the
 *   caller-declared `pluginConfigDir` when present).
 * - Otherwise a `lint.config.*` / `ttsc-lint.config.*` file is discovered by
 *   walking upward from the tsconfig directory (or from `pluginConfigDir` when
 *   present).
 *
 * Returns no contributors while preserving observed discovery inputs when no
 * config file is set or discovered. The Go sidecar reports a missing config.
 */
function resolveConfigFileContributors(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
  evaluator: LintConfigEvaluator,
): {
  contributors: TtscPluginContributor[];
  hostInputHashes: Record<string, string | null>;
  hostInputRealpaths: Record<string, string | null>;
  hostInputs: string[];
} {
  const discovery = discoverLintConfigFile(context, evaluator.readConfig);
  const { selected } = discovery;
  if (selected === undefined) {
    return {
      contributors: [],
      hostInputHashes: discovery.hostInputHashes,
      hostInputRealpaths: discovery.hostInputRealpaths,
      hostInputs: discovery.hostInputs,
    };
  }

  const { file: configPath } = selected;
  let evaluation = emptyEvaluation();
  let out: TtscPluginContributor[];
  try {
    evaluation = readConfigPluginEntries(selected, context, evaluator);
    out = normalizeContributors(evaluation.entries, configPath);
  } catch (error) {
    // A nearer config that appears repairs a failure too.
    throw withHostInputs(error, [
      ...discovery.hostInputs,
      ...watchedPaths(evaluation.dependencies),
    ]);
  }
  const dependencyInputs: string[] = [];
  const hostInputHashes = { ...discovery.hostInputHashes };
  const hostInputRealpaths = { ...discovery.hostInputRealpaths };
  const unstableRealpaths = new Set<string>();
  const unprovenInputs = new Set<string>();
  if (!Object.hasOwn(hostInputHashes, configPath)) {
    unprovenInputs.add(configPath);
  }
  for (const dependency of evaluation.dependencies.flatMap(
    dependencyObservations,
  )) {
    const input = path.resolve(dependency.path);
    dependencyInputs.push(input);
    // An entry record proves the path's kind and link, and an absent file may
    // since be a directory, so both take the state this path has now. A missing
    // entry has nothing to observe, and its digest below proves it.
    const observed =
      dependency.digest === MISSING_DIGEST && dependency.kind === "entry"
        ? ABSENT_CANDIDATE
        : dependency.digest === MISSING_DIGEST || dependency.kind === "entry"
          ? observeConfigCandidate(input)
          : undefined;
    const realpath = observed?.realpath ?? dependency.realpath;
    if (
      !dependency.identityStable ||
      (dependency.kind === "entry" &&
        configEntryDigest(input) !== dependency.digest)
    ) {
      delete hostInputRealpaths[input];
      delete hostInputHashes[input];
      unstableRealpaths.add(input);
      unprovenInputs.add(input);
      continue;
    }
    if (
      Object.prototype.hasOwnProperty.call(hostInputRealpaths, input) &&
      hostInputRealpaths[input] !== realpath
    ) {
      delete hostInputRealpaths[input];
      delete hostInputHashes[input];
      unstableRealpaths.add(input);
    } else if (!unstableRealpaths.has(input)) {
      hostInputRealpaths[input] = realpath;
    }
    let hash: string | null | undefined;
    if (
      dependency.kind === "file" &&
      dependency.digest !== DIRECTORY_INPUT_HASH &&
      /^[0-9a-f]{64}$/.test(dependency.digest)
    ) {
      hash = dependency.digest;
    } else if (
      observed !== undefined &&
      (dependency.kind === "entry" || observed.kind !== "file")
    ) {
      // The public host-input contract uses null for a missing path and one
      // fixed digest for a directory, which stays an exact file candidate.
      hash = observed.hash;
    }
    if (hash === undefined) {
      delete hostInputHashes[input];
      unprovenInputs.add(input);
    } else if (unprovenInputs.has(input)) {
      // A later observation cannot revive proof another evaluation stage
      // could not provide for the same combined descriptor result.
    } else if (
      Object.prototype.hasOwnProperty.call(hostInputHashes, input) &&
      hostInputHashes[input] !== hash
    ) {
      delete hostInputHashes[input];
      unprovenInputs.add(input);
    } else {
      hostInputHashes[input] = hash;
    }
  }
  return {
    contributors: out,
    hostInputHashes,
    hostInputRealpaths,
    hostInputs: [...new Set([...discovery.hostInputs, ...dependencyInputs])],
  };
}

/**
 * The exact paths one watched dependency makes inputs of the descriptor. A
 * directory contributes the names probed in it. One that counts whole has no
 * exact path, and the native host publishes it as a reload directory.
 */
function dependencyObservations(
  dependency: ConfigDependencyFingerprint,
): ConfigDependencyFingerprint[] {
  if (dependency.scope !== "watch") return [];
  if (dependency.kind !== "directory") return [dependency];
  return Object.entries(dependency.entries ?? {}).map(([name, digest]) => ({
    digest,
    identityStable: dependency.identityStable,
    kind: "entry",
    path: path.join(dependency.path, name),
    realpath: null,
    scope: "watch",
  }));
}

/** The exact paths that a watch takes from a record. */
function watchedPaths(
  dependencies: readonly ConfigDependencyFingerprint[],
): string[] {
  return dependencies
    .flatMap(dependencyObservations)
    .map((dependency) => path.resolve(dependency.path));
}

const DIRECTORY_INPUT_HASH = createHash("sha256")
  .update("ttsc:host-input:directory\0")
  .digest("hex");

/** The digest of an entry or an optional file that is not there. */
const MISSING_DIGEST = createHash("sha256").update("missing\0").digest("hex");

const ABSENT_CANDIDATE = {
  kind: "absent",
  hash: null,
  realpath: null,
} as const;

/**
 * A file without `content` still needs evaluation but supplies no cache key. An
 * `unreadable` path did not even tell whether something stands there.
 */
type ConfigCandidate =
  | typeof ABSENT_CANDIDATE
  | { kind: "unreadable"; error: unknown; hash?: undefined; realpath: null }
  | { kind: "directory"; hash: string; realpath: string | null }
  | {
      kind: "file";
      content?: Uint8Array;
      hash?: string;
      realpath: string | null;
    };

/** Explicit directories reach the evaluator so it can report the error. */
type SelectedConfig = {
  file: string;
  observed: Extract<ConfigCandidate, { kind: "directory" | "file" }>;
};

function hostInputRealpath(file: string): string | null {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return null;
  }
}

/**
 * Observe one candidate's existence, content digest and physical target with a
 * single stat for absent paths. Go's os.Stat follows symlinks and junctions, so
 * a directory or dangling link never stops discovery before a valid ancestor.
 */
function observeConfigCandidate(
  file: string,
  read: (file: string) => Uint8Array = fs.readFileSync,
): ConfigCandidate {
  let stat: fs.Stats | undefined;
  try {
    // Most candidates do not exist, and an exception costs more than the read.
    stat = fs.statSync(file, { throwIfNoEntry: false });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return { kind: "unreadable", error, realpath: null };
    }
  }
  if (stat === undefined) return ABSENT_CANDIDATE;
  const realpath = hostInputRealpath(file);
  if (stat.isDirectory()) {
    return { kind: "directory", hash: DIRECTORY_INPUT_HASH, realpath };
  }
  try {
    const content = read(file);
    const hash = createHash("sha256").update(content).digest("hex");
    // Only a directory may publish the host's directory marker (#3343).
    if (hash === DIRECTORY_INPUT_HASH)
      return { kind: "file", content, realpath };
    return { kind: "file", content, hash, realpath };
  } catch {
    return { kind: "file", realpath };
  }
}

/**
 * Mirror native discovery and fingerprint every candidate before selecting. A
 * candidate that cannot be read ends the search, because the walk would take a
 * farther config in its place.
 */
function discoverLintConfigFile(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
  read: LintConfigEvaluator["readConfig"],
): {
  selected?: SelectedConfig;
  hostInputHashes: Record<string, string | null>;
  hostInputRealpaths: Record<string, string | null>;
  hostInputs: string[];
} {
  const hostInputHashes: Record<string, string | null> = {};
  const hostInputRealpaths: Record<string, string | null> = {};
  const hostInputs: string[] = [];
  const inputs = { hostInputHashes, hostInputRealpaths, hostInputs };
  const observe = (file: string) => {
    const observed = observeConfigCandidate(file, read);
    hostInputs.push(file);
    if (observed.kind === "unreadable") {
      throw withHostInputs(
        new Error(
          `@ttsc/lint: cannot read lint config file ${file}: ${(observed.error as Error).message}`,
          { cause: observed.error },
        ),
        hostInputs,
      );
    }
    if (observed.hash !== undefined) hostInputHashes[file] = observed.hash;
    hostInputRealpaths[file] = observed.realpath;
    return observed;
  };
  const configFile = readConfigFileOption(context);
  if (configFile !== undefined) {
    const file = path.resolve(pluginConfigBaseDir(context), configFile);
    const observed = observe(file);
    return observed.kind === "absent"
      ? inputs
      : { ...inputs, selected: { file, observed } };
  }
  const visitedDirectories = new Set<string>();
  for (const origin of discoveryConfigBaseDirs(context)) {
    for (let directory = origin; ; directory = path.dirname(directory)) {
      if (visitedDirectories.has(directory)) break;
      visitedDirectories.add(directory);
      let selected: SelectedConfig | undefined;
      const matches: string[] = [];
      for (const name of LINT_CONFIG_FILENAMES) {
        const file = path.resolve(directory, name);
        if (Object.hasOwn(hostInputRealpaths, file)) continue;
        const observed = observe(file);
        if (observed.kind !== "file") continue;
        selected ??= { file, observed };
        matches.push(name);
      }
      if (matches.length > 1) {
        throw withHostInputs(
          new Error(
            `@ttsc/lint: multiple lint config files found in ${directory} (${matches.join(", ")}); set "configFile" explicitly`,
          ),
          hostInputs,
        );
      }
      if (selected !== undefined) return { ...inputs, selected };
      const parent = path.dirname(directory);
      if (parent === directory) break;
    }
  }
  return inputs;
}

/**
 * Rejects any tsconfig plugin-entry key that is neither a host framework key
 * nor the single lint-specific `configFile` key. Rule, format, and plugin
 * settings live only in the lint config file, so a leftover inline key is
 * surfaced as an explicit migration error rather than silently ignored.
 */
function rejectUnsupportedEntryKeys(entry: ITtscLintPluginConfig): void {
  for (const key of Object.keys(entry as Record<string, unknown>)) {
    if (FRAMEWORK_KEYS.has(key) || key === "configFile") {
      continue;
    }
    throw new Error(
      `@ttsc/lint: tsconfig plugin entry contains unsupported key ${JSON.stringify(key)}. ` +
        `Only "transform", "enabled", and "configFile" are accepted here; ` +
        `put lint rules, format, and contributors in a ` +
        `lint.config.{ts,cts,mts,js,cjs,mjs,json} file.`,
    );
  }
}

/**
 * Reads the optional `configFile` key from the tsconfig plugin entry. It is the
 * only lint-specific key the entry accepts; when present it overrides
 * auto-discovery of the lint config file.
 */
function readConfigFileOption(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
): string | undefined {
  const value = (context.plugin as { configFile?: unknown }).configFile;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`@ttsc/lint: "configFile" must be a non-empty string path`);
  }
  return value;
}

function discoveryConfigBaseDirs(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
): string[] {
  if (context.pluginConfigDir) {
    return [path.resolve(context.cwd ?? ".", context.pluginConfigDir)];
  }
  const tsconfigDir = tsconfigBaseDir(context);
  const cwd = path.resolve(context.cwd ?? context.projectRoot);
  return tsconfigDir === cwd ? [tsconfigDir] : [tsconfigDir, cwd];
}

/**
 * Base directory for resolving a relative `configFile` from the tsconfig plugin
 * entry. Mirrors the Go side (driver.PluginConfigBaseDir): the caller-declared
 * pluginConfigDir wins when present — the resolved tsconfig is then a generated
 * wrapper in a temp directory that no longer identifies the project — otherwise
 * the tsconfig directory, falling back to the working directory.
 */
function pluginConfigBaseDir(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
): string {
  if (context.pluginConfigDir) {
    return path.resolve(context.cwd ?? ".", context.pluginConfigDir);
  }
  return tsconfigBaseDir(context);
}

function tsconfigBaseDir(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
): string {
  const cwd = context.cwd ?? context.projectRoot;
  if (context.tsconfig) {
    return path.dirname(
      path.isAbsolute(context.tsconfig)
        ? context.tsconfig
        : path.join(cwd, context.tsconfig),
    );
  }
  return path.resolve(cwd);
}

function readConfigPluginEntries(
  selected: SelectedConfig,
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
  evaluator: LintConfigEvaluator,
): ConfigPluginEvaluation {
  // A JSON config that can bring no contributor with it — no `plugins` map and
  // no `extends` chain to follow — has nothing to extract, and reading it runs
  // no user code, so the isolated evaluator is not needed to keep its strings
  // away from stdout. Skipping it there matters beyond the cost: the evaluator
  // is a real subprocess, and a host that only wanted to know whether there
  // were contributors would otherwise depend on a launcher being resolvable and
  // on a compiler accepting one more invocation.
  if (jsonConfigDeclaresNoContributor(selected)) {
    return emptyEvaluation();
  }
  // Every other config uses the same isolated evaluator. Executable config can
  // name contributor packages whose top-level code writes to stdout, so loading
  // it in this host process would corrupt CLI JSON or preface the first LSP
  // frame.
  return readEvaluatedConfigPlugins(selected, context, evaluator);
}

/** The evaluation of a config that nothing had to run. */
function emptyEvaluation(): ConfigPluginEvaluation {
  return { dependencies: [], entries: [], environment: { reads: [] } };
}

function jsonConfigDeclaresNoContributor({
  file,
  observed,
}: SelectedConfig): boolean {
  if (
    observed.kind !== "file" ||
    observed.content === undefined ||
    path.extname(file).toLowerCase() !== ".json"
  )
    return false;
  try {
    const { buffer, byteOffset, byteLength } = observed.content;
    const value = ConfigJsonText.parse(
      Buffer.from(buffer, byteOffset, byteLength).toString("utf8"),
    );
    return !configMayDeclareContributor(value);
  } catch {
    // A malformed config is the evaluator's diagnostic to report, not this
    // shortcut's, so it falls through to the path that reports it.
    return false;
  }
}

/**
 * Whether any object in a config could still bring a contributor with it.
 *
 * A `plugins` map names one directly. An `extends` chain names one indirectly:
 * the base it points at may be executable and may declare contributors of its
 * own, and following that chain is the evaluator's job. Treating a config that
 * extends anything as undecidable here is what keeps this shortcut from
 * silently dropping a contributor the base would have supplied.
 */
function configMayDeclareContributor(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((entry) => configMayDeclareContributor(entry));
  }
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  for (const key of ["plugins", "extends"]) {
    const declared = record[key];
    if (declared !== undefined && declared !== null) return true;
  }
  return false;
}

/**
 * Resolves contributor plugin entries declared in any executable lint config,
 * memoized through the shared on-disk config cache.
 *
 * Evaluating such a config spawns a full `ttsx` subprocess. Typed extends bases
 * additionally use their own synthetic project and launcher, so their package
 * format is not replaced by the consuming project's compiler options.
 * JavaScript and JSON bases share their containing evaluator. A monorepo build
 * runs one `ttsc` process per package. A completed cache entry avoids another
 * evaluation of the same unchanged config; simultaneous cold processes may
 * still evaluate it independently. The cache key covers the entry's path and
 * exact contents; the payload also fingerprints every local module reached from
 * that entry, and holds a digest of the environment variables that the
 * evaluation asked for. An entry or helper edit therefore re-evaluates cleanly
 * without treating installed packages as project watch inputs, and a changed
 * variable re-evaluates a config that reads it. The package that asks is no
 * part of the key: the evaluator starts in its own scratch directory, and its
 * resolution root only bounds which directories it records.
 */
function readEvaluatedConfigPlugins(
  selected: SelectedConfig,
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
  evaluator: LintConfigEvaluator,
): ConfigPluginEvaluation {
  const { file: configPath, observed } = selected;
  const { env = process.env } = evaluator;
  const resolutionRoot = path.resolve(pluginConfigBaseDir(context));
  const cacheKey =
    evaluator.cached &&
    observed.kind === "file" &&
    observed.content !== undefined
      ? configCacheKey("plugins", configPath, observed.content)
      : undefined;
  if (cacheKey) {
    const cached = readConfigPluginCache(
      cacheKey,
      configPath,
      resolutionRoot,
      env,
    );
    // Re-validate cached entries before trusting them: a contributor's
    // resolved `source` directory may have moved since the entry was
    // written. A stale entry falls through to a fresh evaluation rather
    // than being forwarded to ttsc's plugin builder as a dead path.
    if (
      cached &&
      cached.entries.every(isValidConfigPluginEntry) &&
      configDependenciesAreCurrent(cached.dependencies, selected)
    ) {
      return cached;
    }
  }
  // A config can be saved while it is being evaluated. Retry a bounded number
  // of times until every dependency still has the bytes the module hook saw.
  // A continuously changing config remains usable but is deliberately not
  // cached; watch will schedule another cycle.
  let evaluation: ConfigPluginEvaluation;
  for (let attempt = 0; attempt < 3; attempt++) {
    evaluation = evaluateConfigPlugins(configPath, context, evaluator);
    if (configDependenciesAreCurrent(evaluation.dependencies)) {
      // A save can leave a current evaluation for different bytes. It cannot
      // be published under the key of the earlier discovery (#3467).
      if (
        cacheKey &&
        evaluation.dependencies.some(
          (input) =>
            input.kind === "file" &&
            input.path === configPath &&
            input.digest === observed.hash &&
            input.realpath === observed.realpath,
        )
      )
        writeConfigCache(cacheKey, evaluation, configPath, resolutionRoot, env);
      return evaluation;
    }
  }
  return evaluation!;
}

/**
 * Reports whether a cached plugin entry is still usable: a well-formed
 * namespace and an absolute `source` that still points at a directory. Pure
 * predicate — never throws — so a malformed cache entry simply triggers
 * re-evaluation instead of aborting plugin discovery.
 */
function isValidConfigPluginEntry(entry: unknown): entry is ConfigPluginEntry {
  if (
    entry == null ||
    typeof entry !== "object" ||
    typeof (entry as ConfigPluginEntry).namespace !== "string" ||
    typeof (entry as ConfigPluginEntry).source !== "string"
  ) {
    return false;
  }
  const { namespace, source } = entry as ConfigPluginEntry;
  if (!NAMESPACE_PATTERN.test(namespace) || !path.isAbsolute(source)) {
    return false;
  }
  try {
    return fs.statSync(source).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Evaluate typed bases with their own project and merge base-first entries and
 * observed inputs. JavaScript and JSON bases remain in their containing
 * evaluator. A call-owned memo avoids evaluating the same typed base twice; no
 * result escapes the validated aggregate config cache.
 */
function evaluateConfigPlugins(
  configPath: string,
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
  evaluator: LintConfigEvaluator,
  chain: readonly string[] = [configPath],
  evaluated: Map<string, ConfigPluginEvaluation> = new Map(),
): ConfigPluginEvaluation {
  const existing = evaluated.get(configPath);
  if (existing !== undefined) return existing;
  const payload = evaluator.evaluate(configPath, chain);
  const dependencies = normalizeConfigDependencyFingerprints(
    payload.dependencies,
  );
  const nestedDependencies: ConfigDependencyFingerprint[] = [];
  const nestedEnvironments: ConfigEnvironment[] = [];
  try {
    const entries = readPluginEntries(configPath, payload, chain, (base) => {
      const { dependencies, entries, environment } = evaluateConfigPlugins(
        base.configFile,
        context,
        evaluator,
        base.chain,
        evaluated,
      );
      nestedDependencies.push(...dependencies);
      nestedEnvironments.push(environment);
      return entries;
    });
    if (dependencies === undefined) {
      throw new Error(
        `@ttsc/lint: lint config ${configPath} evaluator returned malformed dependency fingerprints`,
      );
    }
    const environment = normalizeConfigEnvironment(payload.environment);
    if (environment === undefined) {
      throw new Error(
        `@ttsc/lint: lint config ${configPath} evaluator returned a malformed environment record`,
      );
    }
    // The native host evaluates a typed config the same way, and a JavaScript
    // one in plain Node, so only the first result can stand for both.
    if (
      evaluator.cached &&
      payload.value !== undefined &&
      [".ts", ".cts", ".mts"].includes(path.extname(configPath).toLowerCase())
    ) {
      writeNativeConfigCache(
        configPath,
        path.resolve(pluginConfigBaseDir(context)),
        { dependencies, environment, value: payload.value },
        evaluator.env ?? process.env,
      );
    }
    const evaluation = {
      dependencies: mergeConfigDependencies([
        ...dependencies,
        ...nestedDependencies,
      ]),
      entries,
      environment: mergeConfigEnvironments([
        environment,
        ...nestedEnvironments,
      ]),
    };
    evaluated.set(configPath, evaluation);
    return evaluation;
  } catch (error) {
    throw withHostInputs(
      error,
      watchedPaths([...(dependencies ?? []), ...nestedDependencies]),
    );
  }
}

/**
 * Validates the entries of one evaluation. `evaluateBase` answers a request for
 * a typed base with the entries of that base, which stand in its place.
 */
function readPluginEntries(
  configPath: string,
  payload: LintConfigEvaluatorResult,
  chain: readonly string[],
  evaluateBase: (base: {
    chain: string[];
    configFile: string;
  }) => ConfigPluginEntry[],
): ConfigPluginEntry[] {
  if (!Array.isArray(payload.entries)) {
    throw new Error(
      `@ttsc/lint: lint config ${configPath} evaluator omitted its plugin-entry array`,
    );
  }
  return payload.entries.flatMap((entry): ConfigPluginEntry[] => {
    if (entry !== null && typeof entry === "object" && "configFile" in entry) {
      if (
        typeof entry.configFile !== "string" ||
        !path.isAbsolute(entry.configFile) ||
        !Array.isArray(entry.chain) ||
        entry.chain.length <= chain.length ||
        entry.chain.length > 32 ||
        entry.chain.some(
          (location, index) =>
            typeof location !== "string" ||
            (index < chain.length && location !== chain[index]),
        ) ||
        entry.chain.at(-1) !== entry.configFile ||
        new Set(entry.chain).size !== entry.chain.length
      )
        throw new Error(
          `@ttsc/lint: lint config ${configPath} evaluator returned a malformed base-config request`,
        );
      return evaluateBase(entry);
    }
    // Contributor objects supply absolute source directories. Validate that
    // boundary without re-routing directories through module resolution.
    if (
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.namespace !== "string"
    ) {
      throw new Error(
        `@ttsc/lint: lint config ${configPath} evaluator returned a malformed plugin entry`,
      );
    }
    if (!NAMESPACE_PATTERN.test(entry.namespace)) {
      throw new Error(
        `@ttsc/lint: lint config ${configPath} namespace ${JSON.stringify(entry.namespace)} must match /^[a-z][a-z0-9_-]*$/`,
      );
    }
    if (typeof entry.source !== "string" || entry.source.length === 0) {
      throw new Error(
        `@ttsc/lint: lint config ${configPath} plugin ${JSON.stringify(entry.namespace)} did not expose a "source" string`,
      );
    }
    if (!path.isAbsolute(entry.source)) {
      throw new Error(
        `@ttsc/lint: lint config ${configPath} plugin ${JSON.stringify(entry.namespace)} "source" must be absolute; got ${JSON.stringify(entry.source)}`,
      );
    }
    if (!findNearestNodeModules.leadsToDirectory(entry.source)) {
      // The config can be right and the directory still to come.
      throw withHostInputs(
        new Error(
          `@ttsc/lint: lint config ${configPath} plugin ${JSON.stringify(entry.namespace)} "source" must be an existing directory: ${entry.source}`,
        ),
        [entry.source],
      );
    }
    return [{ namespace: entry.namespace, source: entry.source }];
  });
}

/**
 * Unites the records of a config and its bases, and refuses two that disagree
 * about one input, since no single state of the disk gave both.
 */
function mergeConfigDependencies(
  dependencies: readonly ConfigDependencyFingerprint[],
): ConfigDependencyFingerprint[] {
  const merged = new Map<string, ConfigDependencyFingerprint>();
  for (const dependency of dependencies) {
    const key = dependency.kind + "\0" + dependency.path;
    const previous = merged.get(key);
    if (
      previous !== undefined &&
      (previous.realpath !== dependency.realpath ||
        // Two sets of names say nothing about the rest of a listing.
        (previous.digest !== dependency.digest &&
          (previous.entries === undefined ||
            dependency.entries === undefined)) ||
        Object.entries(dependency.entries ?? {}).some(
          ([name, digest]) => (previous.entries?.[name] ?? digest) !== digest,
        ))
    ) {
      throw new Error(
        `@ttsc/lint: config dependency changed between base evaluations: ${dependency.path}`,
      );
    }
    merged.set(key, {
      ...dependency,
      // Each evaluation counts its own names, and one that needs the whole
      // directory decides for both.
      entries:
        dependency.entries === undefined ||
        (previous !== undefined && previous.entries === undefined)
          ? undefined
          : { ...previous?.entries, ...dependency.entries },
      identityStable:
        dependency.identityStable && (previous?.identityStable ?? true),
      scope:
        dependency.scope === "watch" || previous?.scope === "watch"
          ? "watch"
          : "cache",
    });
  }
  return [...merged.values()];
}

/**
 * Evaluates one lint config in an isolated ttsx process.
 *
 * The request is a loader, its tsconfig and one command line, all below a
 * private directory that is removed afterward. The answer is the file the
 * loader writes there. `host` holds everything else the evaluation reads, so a
 * unit test sees the request and supplies each class of answer without a
 * process.
 *
 * @internal
 */
export function evaluateConfigWithTtsx(
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
  configPath: string,
  chain: readonly string[],
  host: LintConfigHost = defaultLintConfigHost(),
): LintConfigEvaluatorResult {
  const tempDir = createConfigLoaderTempDirectory(
    configPath,
    os.tmpdir(),
    host.env.TTSC_PLUGIN_RECORD_ROOT,
    context.projectRoot,
    host.env,
  );
  try {
    const nearestNodeModules = findNearestNodeModules(path.dirname(configPath));
    linkNearestNodeModules(tempDir, nearestNodeModules);
    const loaderPath = path.join(tempDir, "loader.mts");
    const outputPath = path.join(tempDir, "result.json");
    const tsconfigPath = path.join(tempDir, "tsconfig.json");
    const resolutionRoot = path.resolve(pluginConfigBaseDir(context));
    // The native host runs the same file (linthost/config_loader.go). Its
    // inputs are quoted placeholders, each replaced by a JSON literal. A
    // replacer function keeps a `$` in a path from being read as a pattern.
    const loaderInputs: Record<string, unknown> = {
      '"%CONFIG_IMPORT%"': pathToFileURL(configPath).href,
      '"%CONFIG_OUTPUT%"': outputPath,
      '"%CONFIG_ROOT%"': resolutionRoot,
      '["%CONFIG_CHAIN%"]': chain,
    };
    const loaderText = (name: string): string =>
      fs.readFileSync(
        path.resolve(context.dirname, "..", "linthost", name),
        "utf8",
      );
    const loaderSource = loaderText("config_loader.mts").replace(
      /"%CONFIG_EVALUATION%";|"%CONFIG_(?:IMPORT|OUTPUT|ROOT)%"|\["%CONFIG_CHAIN%"\]/g,
      (key) =>
        key === '"%CONFIG_EVALUATION%";'
          ? loaderText("config_evaluation.cjs")
          : JSON.stringify(loaderInputs[key]),
    );
    fs.writeFileSync(loaderPath, loaderSource, "utf8");
    fs.writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            // `.mjs` and `.js` configs reach this loader because Node
            // cannot `require()` ESM synchronously, and the compiler admits
            // them only with `allowJs`. The checks are those of the native
            // host (configloader.LenientChecks): a type error stops the run,
            // while an untyped parameter passes.
            allowImportingTsExtensions: true,
            allowJs: true,
            checkJs: false,
            // The config is a Node module, so Node's rule decides its format:
            // the nearest `package.json` `type` above it. Hardcoding one answer
            // ran every ambiguous `.ts` config as ESM and broke `__dirname` in
            // an ordinary CommonJS package (#1068). `moduleResolution` stays
            // `bundler`, which tsgo accepts for both kinds, so extensionless
            // relative imports keep resolving either way.
            module: configModuleOption(configPath),
            moduleResolution: "bundler",
            jsx: "preserve",
            noImplicitAny: false,
            outDir: path.join(tempDir, "out").replace(/\\/g, "/"),
            rewriteRelativeImportExtensions: true,
            rootDir: path.parse(tempDir).root.replace(/\\/g, "/"),
            skipLibCheck: true,
            strict: false,
            target: "ES2022",
            // TypeScript 7 includes no ambient type package unless `types` asks
            // for it, and this Program extends nothing, so without the wildcard
            // a config could not name a single Node global (#1068). The loader
            // directory links the config's nearest `node_modules`, so the
            // default `typeRoots` walk finds exactly what the project installed.
            types: ["*"],
          },
          files: [
            loaderPath.replace(/\\/g, "/"),
            ...(path.extname(configPath).toLowerCase() === ".json"
              ? []
              : [configPath.replace(/\\/g, "/")]),
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const anchors = configToolAnchors(configPath, context);
    const ttsxBinary = resolveTtsxLauncher(anchors, host.env);
    // The loader only checks and runs the user's lint config to extract its
    // plugin entries. The transform and check plugins of the host project
    // (`@nestia/core`, `typia`, …) have no part in it, and one that demands
    // `strict` in the project it sees would refuse this lenient tsconfig.
    // The bootstrap is unique to this evaluation and is removed afterward.
    // It has no reusable project generation or persistent-cache lifetime, so
    // its runtime storage stays inside the scratch too. ttsx would otherwise
    // place it below the nearest installation, which is the project's own
    // `node_modules` linked above: writing there moves a directory the host's
    // descriptor proof observed while this evaluation ran.
    const args = [
      "--project",
      tsconfigPath,
      "--cwd",
      tempDir,
      "--cache-dir",
      path.join(tempDir, "cache"),
      "--no-plugins",
      "--no-cache",
      loaderPath,
    ];
    const tsgoBinary = resolveConfigTsgo(anchors, host.env);
    if (tsgoBinary) {
      args.unshift("--binary", tsgoBinary);
    }
    const env = {
      ...nodeConfigLoaderEnv(nearestNodeModules, host.env),
    };
    const command = ttsxThroughNodeIfNeeded(ttsxBinary, env, tempDir, host);
    const result = runTraced(
      host,
      "lint-typescript-config-plugin-extractor",
      command.binary,
      [...command.prefix, ...args],
      {
        cwd: tempDir,
        env,
        // Both child streams are human output, and they go straight to this
        // process's stderr as they are written. Nothing is collected here: the
        // parent's stdout is reserved for compiler JSON and LSP frames, and
        // buffering the child only to replay it afterwards is what forced an
        // invented output ceiling and made a long evaluation print nothing at all.
        stdio: ["ignore", 2, 2],
        windowsHide: true,
      },
    );
    // What a repair may touch is what the evaluation read until it failed. No
    // record says that when ttsx refused the project before it started the
    // loader, as it does for a syntax error, so the project itself is asked.
    const failed = (error: Error, record?: unknown): unknown => {
      const read = normalizeConfigDependencyFingerprints(record);
      return withHostInputs(
        error,
        read !== undefined
          ? watchedPaths(read)
          : listProjectSources(host, tsgoBinary, {
              cwd: tempDir,
              env,
              loaderPath,
              tsconfigPath,
            }),
      );
    };
    const processFailure = configEvaluatorProcessFailure(result, configPath);
    if (processFailure) {
      // The evaluator's stack already reached the user's stderr as it ran. What
      // it could not put there is a reason a caller can act on, so that arrives
      // through the result file instead.
      const { dependencies, reason } = readConfigEvaluatorFailure(outputPath);
      throw failed(
        reason === ""
          ? processFailure
          : new Error(`${processFailure.message}\n${reason}`),
        dependencies,
      );
    }
    try {
      return JSON.parse(
        fs.readFileSync(outputPath, "utf8"),
      ) as LintConfigEvaluatorResult;
    } catch (error) {
      throw failed(
        new Error(
          `@ttsc/lint: lint config ${configPath} evaluator returned invalid JSON: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      );
    }
  } finally {
    removeEvaluationTempDir(tempDir);
  }
}

/**
 * The source files of an evaluation's project, for one that left no record. The
 * native host names the same files (`typedConfigSources` in
 * linthost/config.go).
 *
 * The compiler lists them also when one does not parse. The errors that it
 * prints before the list were shown by ttsx, and name no file by their whole
 * line. Declarations and installed packages are left out, as they are no part
 * of the watched graph of a config that runs. A compiler that gives no answer
 * leaves the failure as it is.
 */
function listProjectSources(
  host: LintConfigHost,
  tsgoBinary: string | undefined,
  project: {
    cwd: string;
    env: NodeJS.ProcessEnv;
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

// ────────────────────────────────────────────────────────────────────────────
// Config cache (shared with the Go sidecar — packages/lint/linthost/config.go)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Namespaces the on-disk config cache. It must equal the Go sidecar's
 * `configCacheVersion`, which reads the records `writeNativeConfigCache`
 * stores; bump both when the shape or evaluator semantics change.
 */
const CONFIG_CACHE_VERSION = "v16";

/**
 * Directory shared by this factory and the Go sidecar for cached lint configs.
 * The `kind` segment of the cache key separates the contributors stored here
 * from the evaluated config, which either side can store for the Go sidecar.
 */
function configCacheDir(
  configPath: string,
  resolutionRoot: string,
): string | undefined {
  try {
    const temporary = systemTempOutsideProject(path.dirname(configPath), [
      resolutionRoot,
    ]);
    const dir = path.join(temporary, "ttsc-lint-config-cache");
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    return entry === undefined || entry.isDirectory() ? dir : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Content-addressed cache key for a lint config file. Mirrors the Go sidecar's
 * `configCacheKey`: a version tag, a namespace `kind`, the config's absolute
 * path, and its exact bytes.
 */
function configCacheKey(
  kind: string,
  configPath: string,
  content: Uint8Array,
): string {
  return createHash("sha256")
    .update(CONFIG_CACHE_VERSION)
    .update("\0")
    .update(kind)
    .update("\0")
    .update(path.resolve(configPath))
    .update("\0")
    .update(content)
    .digest("hex");
}

/**
 * Returns the cached plugin-entry list for `cacheKey`, or undefined on any miss
 * — a missing file, an unreadable file, a malformed evaluation envelope, or an
 * evaluation under other values of the variables it asked for. Every failure is
 * a soft miss: the caller re-evaluates.
 */
function readConfigPluginCache(
  cacheKey: string,
  configPath: string,
  resolutionRoot: string,
  env: NodeJS.ProcessEnv,
): ConfigPluginEvaluation | undefined {
  const dir = configCacheDir(configPath, resolutionRoot);
  if (dir === undefined) return undefined;
  let body: string;
  try {
    body = fs.readFileSync(path.join(dir, `${cacheKey}.json`), "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(body);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as ConfigPluginEvaluation).entries) ||
      !Array.isArray((parsed as ConfigPluginEvaluation).dependencies)
    ) {
      return undefined;
    }
    const dependencies = normalizeConfigDependencyFingerprints(
      (parsed as ConfigPluginEvaluation).dependencies,
    );
    if (dependencies === undefined) return undefined;
    const record = (parsed as { environment?: { digest?: unknown } })
      .environment;
    const environment = normalizeConfigEnvironment(record);
    if (
      environment === undefined ||
      record?.digest !== digestConfigEnvironment(environment, env)
    )
      return undefined;
    return {
      dependencies,
      entries: (parsed as ConfigPluginEvaluation).entries,
      environment,
    };
  } catch {
    return undefined;
  }
}

/**
 * Stores an evaluated typed config under the key and in the shape the native
 * host reads (`cachedConfigEvaluation` in linthost/config.go), so that host
 * does not evaluate the same config again. A config that moved while it was
 * evaluated is left to the host.
 */
function writeNativeConfigCache(
  configPath: string,
  resolutionRoot: string,
  evaluation: {
    dependencies: readonly ConfigDependencyFingerprint[];
    environment: ConfigEnvironment;
    value: Record<string, unknown>;
  },
  env: NodeJS.ProcessEnv,
): void {
  // A typed base may have been read only by the isolated evaluator. Observe
  // it now so validation and the native key refer to the same bytes.
  const observed = observeConfigCandidate(configPath);
  if (
    observed.kind !== "file" ||
    observed.content === undefined ||
    !configDependenciesAreCurrent(evaluation.dependencies, {
      file: configPath,
      observed,
    })
  )
    return;
  writeConfigCache(
    configCacheKey("config-graph", configPath, observed.content),
    { ...evaluation, dependenciesTracked: true },
    configPath,
    resolutionRoot,
    env,
  );
}

/**
 * Writes `evaluation` to the config cache under `cacheKey`, with the answer
 * that `env` gives to its question about the environment. Best-effort: any
 * failure leaves the cache cold rather than aborting plugin discovery. The
 * temp-file + rename keeps a concurrent reader in a sibling `ttsc` process from
 * observing a half-written file.
 */
function writeConfigCache(
  cacheKey: string,
  evaluation: { environment: ConfigEnvironment; [member: string]: unknown },
  configPath: string,
  resolutionRoot: string,
  env: NodeJS.ProcessEnv,
): void {
  try {
    const dir = configCacheDir(configPath, resolutionRoot);
    if (dir === undefined) return;
    try {
      fs.mkdirSync(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (configCacheDir(configPath, resolutionRoot) !== dir) return;
    const { environment } = evaluation;
    const record = {
      ...evaluation,
      environment: {
        ...environment,
        digest: digestConfigEnvironment(environment, env),
      },
    };
    const tmp = path.join(
      dir,
      `${cacheKey}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      fs.writeFileSync(tmp, JSON.stringify(record), "utf8");
      fs.renameSync(tmp, path.join(dir, `${cacheKey}.json`));
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // A successful rename already consumed the temporary path.
      }
    }
    pruneConfigCache(dir);
  } catch {
    // Cold cache on failure — the next invocation re-evaluates.
  }
}

function normalizeConfigDependencyFingerprints(
  value: unknown,
): ConfigDependencyFingerprint[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const dependencies = new Map<string, ConfigDependencyFingerprint>();
  for (const candidate of value) {
    if (
      candidate === null ||
      typeof candidate !== "object" ||
      typeof (candidate as ConfigDependencyFingerprint).path !== "string" ||
      typeof (candidate as ConfigDependencyFingerprint).digest !== "string" ||
      typeof (candidate as ConfigDependencyFingerprint).identityStable !==
        "boolean" ||
      ((candidate as ConfigDependencyFingerprint).realpath !== null &&
        (typeof (candidate as ConfigDependencyFingerprint).realpath !==
          "string" ||
          !path.isAbsolute(
            (candidate as ConfigDependencyFingerprint).realpath as string,
          ))) ||
      !["directory", "entry", "file", "optional-file"].includes(
        (candidate as ConfigDependencyFingerprint).kind,
      ) ||
      !isValidDependencyEntries(candidate as ConfigDependencyFingerprint) ||
      !["cache", "watch"].includes(
        (candidate as ConfigDependencyFingerprint).scope,
      )
    ) {
      return undefined;
    }
    const candidatePath = (candidate as ConfigDependencyFingerprint).path;
    const digest = (candidate as ConfigDependencyFingerprint).digest;
    const kind = (candidate as ConfigDependencyFingerprint).kind;
    const identityStable = (candidate as ConfigDependencyFingerprint)
      .identityStable;
    const realpath = (candidate as ConfigDependencyFingerprint).realpath;
    const scope = (candidate as ConfigDependencyFingerprint).scope;
    if (
      !path.isAbsolute(candidatePath) ||
      (digest !== "" && !/^[0-9a-f]{64}$/.test(digest))
    ) {
      return undefined;
    }
    const location = path.resolve(candidatePath);
    // The same lexical path can be both a traversed directory and an exact
    // file candidate. Those observations have different freshness contracts:
    // one fingerprints the listing, while the other fingerprints its entry
    // type. Preserve both, but still reject contradictory duplicates of one
    // kind.
    const key = kind + "\0" + location;
    const previous = dependencies.get(key);
    if (
      previous !== undefined &&
      (previous.digest !== digest ||
        previous.identityStable !== identityStable ||
        previous.kind !== kind ||
        previous.realpath !== realpath ||
        previous.scope !== scope)
    ) {
      return undefined;
    }
    dependencies.set(key, {
      digest,
      entries: (candidate as ConfigDependencyFingerprint).entries,
      identityStable,
      kind,
      path: location,
      realpath,
      scope,
    });
  }
  return [...dependencies.values()].sort((left, right) =>
    left.path.localeCompare(right.path),
  );
}

/** Admits single names of one directory, each with a complete digest. */
function isValidDependencyEntries(
  dependency: ConfigDependencyFingerprint,
): boolean {
  const { entries, kind } = dependency;
  if (entries === undefined) return true;
  return (
    kind === "directory" &&
    entries !== null &&
    typeof entries === "object" &&
    Object.entries(entries).every(
      ([name, digest]) =>
        name !== "" &&
        name !== "." &&
        name !== ".." &&
        name === path.basename(name) &&
        typeof digest === "string" &&
        /^[0-9a-f]{64}$/.test(digest),
    )
  );
}

/**
 * A cache key already supplies a fresh observation of the entry. Require its
 * fingerprint in the graph and check every other dependency on disk. After an
 * evaluation the earlier discovery is stale, so check the entry afresh too.
 */
function configDependenciesAreCurrent(
  dependencies: readonly ConfigDependencyFingerprint[],
  selected?: SelectedConfig,
): boolean {
  if (dependencies.length === 0) return false;
  let found = selected === undefined;
  const current = dependencies.every((dependency) => {
    if (!dependency.identityStable) return false;
    if (!/^[0-9a-f]{64}$/.test(dependency.digest)) return false;
    if (
      selected !== undefined &&
      dependency.kind === "file" &&
      dependency.path === selected.file
    ) {
      found = true;
      return (
        dependency.realpath === selected.observed.realpath &&
        dependency.digest === selected.observed.hash
      );
    }
    if (dependency.realpath !== hostInputRealpath(dependency.path))
      return false;
    if (dependency.entries !== undefined) {
      return Object.entries(dependency.entries).every(
        ([name, digest]) =>
          configEntryDigest(path.join(dependency.path, name)) === digest,
      );
    }
    try {
      const digest =
        dependency.kind === "directory"
          ? configDirectoryDigest(dependency.path)
          : dependency.kind === "entry"
            ? configEntryDigest(dependency.path)
            : dependency.kind === "optional-file"
              ? configOptionalFileDigest(dependency.path)
              : createHash("sha256")
                  .update(fs.readFileSync(dependency.path))
                  .digest("hex");
      return digest === dependency.digest;
    } catch {
      return false;
    }
  });
  return current && found;
}

function configDirectoryDigest(location: string): string {
  const entries: Buffer[] = [];
  if (process.platform === "win32") {
    for (const entry of fs.readdirSync(location, { withFileTypes: true })) {
      let target = Buffer.alloc(0);
      if (entry.isSymbolicLink()) {
        try {
          target = Buffer.from(
            fs.readlinkSync(path.join(location, entry.name)),
            "utf8",
          );
        } catch {
          target = Buffer.from("<unreadable>");
        }
      }
      entries.push(
        configDirectoryDigestRecord(Buffer.from(entry.name), entry, target),
      );
    }
  } else {
    for (const entry of fs.readdirSync(location, {
      encoding: "buffer",
      withFileTypes: true,
    })) {
      let target = Buffer.alloc(0);
      if (entry.isSymbolicLink()) {
        try {
          target = fs.readlinkSync(
            Buffer.concat([
              Buffer.from(location),
              Buffer.from(path.sep),
              entry.name,
            ]),
            { encoding: "buffer" },
          );
        } catch {
          target = Buffer.from("<unreadable>");
        }
      }
      entries.push(configDirectoryDigestRecord(entry.name, entry, target));
    }
  }
  entries.sort(Buffer.compare);
  const serialized = Buffer.concat(
    entries.flatMap((entry, index) =>
      index === 0 ? [entry] : [Buffer.from([0]), entry],
    ),
  );
  return createHash("sha256").update(serialized).digest("hex");
}

function configDirectoryDigestRecord(
  name: Buffer,
  entry: {
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  },
  target: Buffer,
): Buffer {
  const kind = entry.isDirectory()
    ? "directory"
    : entry.isFile()
      ? "file"
      : entry.isSymbolicLink()
        ? "symlink"
        : "other";
  return Buffer.concat([name, Buffer.from("\0" + kind + "\0"), target]);
}

/** The digests below reproduce the ones the loader script writes. */
function configOptionalFileDigest(location: string): string {
  try {
    if (fs.statSync(location, { throwIfNoEntry: false })?.isFile()) {
      return createHash("sha256")
        .update(
          Buffer.concat([Buffer.from("file\0"), fs.readFileSync(location)]),
        )
        .digest("hex");
    }
  } catch {
    // Missing and unreadable candidates share the absent state.
  }
  return MISSING_DIGEST;
}

/** One path's own existence, kind and link target. */
function configEntryDigest(location: string): string {
  let entry: fs.Stats | undefined;
  try {
    entry = fs.lstatSync(location, { throwIfNoEntry: false });
  } catch {
    // An unreadable entry counts as missing.
  }
  if (entry === undefined) return MISSING_DIGEST;
  if (entry.isSymbolicLink()) {
    let target: Buffer;
    try {
      target = fs.readlinkSync(location, { encoding: "buffer" });
    } catch {
      target = Buffer.from("<unreadable>");
    }
    return createHash("sha256")
      .update(Buffer.concat([Buffer.from("symlink\0"), target]))
      .digest("hex");
  }
  const kind = entry.isDirectory()
    ? "directory"
    : entry.isFile()
      ? "file"
      : "other";
  return createHash("sha256")
    .update(kind + "\0")
    .digest("hex");
}

// ────────────────────────────────────────────────────────────────────────────
// Shared helpers
// ────────────────────────────────────────────────────────────────────────────

/**
 * The loader tsconfig's `module` for a given config file: the module kind Node
 * would give the file itself.
 *
 * An explicit `.cts`/`.cjs` or `.mts`/`.mjs` extension already decides the emit
 * format on its own, so those keep the ES-module setting and let the extension
 * win — the same precedence tsgo applies. Everything ambiguous walks up for the
 * nearest `package.json` `type`, exactly as Node does when it loads the file.
 */
function configModuleOption(configPath: string): string {
  const extension = path.extname(configPath).toLowerCase();
  if (extension !== ".ts" && extension !== ".tsx" && extension !== ".js") {
    return "ESNext";
  }
  return nearestPackageType(configPath) === "commonjs" ? "CommonJS" : "ESNext";
}

/**
 * Nearest `package.json` `"type"` at or above `configPath`, mirroring Node's
 * package-scope lookup: the walk stops at the **first** manifest it finds, and
 * a manifest that declares no `"type"` means CommonJS rather than a reason to
 * keep climbing. Reaching the filesystem root without any manifest also means
 * CommonJS.
 */
function nearestPackageType(configPath: string): "commonjs" | "module" {
  let dir = path.dirname(path.resolve(configPath));
  for (;;) {
    // One read rather than a stat-then-read: an unreadable entry and a missing
    // one are the same answer here — keep walking — and the Go loaders resolve
    // it the same way, so the four implementations of this rule cannot drift.
    let raw: string | undefined;
    try {
      raw = fs.readFileSync(path.join(dir, "package.json"), "utf8");
    } catch {
      raw = undefined;
    }
    if (raw !== undefined) {
      try {
        const manifest = ConfigJsonText.parse(raw);
        const type =
          typeof manifest === "object" && manifest !== null
            ? (manifest as { type?: unknown }).type
            : undefined;
        return type === "module" ? "module" : "commonjs";
      } catch {
        // A manifest that does not parse still bounds the package scope; Node
        // refuses to look past it, and CommonJS is the format it defaults to.
        return "commonjs";
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return "commonjs";
    }
    dir = parent;
  }
}

function linkNearestNodeModules(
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

function nodeConfigLoaderEnv(
  nodeModules: string | undefined,
  inherited: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...inherited };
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
 * The config comes first, because its own installation decides which toolchain
 * its imports were written against. The project answers for a config outside
 * its tree. The descriptor comes last, for a fixture or a workspace that
 * installs the lint package alone. The native host asks the first two in the
 * same order (`Anchors` in `driver/configloader`).
 */
function configToolAnchors(
  configPath: string,
  context: TtscPluginFactoryContext<ITtscLintPluginConfig>,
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
 * The evaluator builds the loader in an ephemeral directory, so the child it
 * spawns cannot discover `typescript` the way an ordinary invocation does: the
 * directory is not in the project, and `linkNearestNodeModules` is the only
 * thing that puts the project's modules within reach of it. Leaving the child
 * to re-derive the compiler from there made this work by inheritance —
 * `TTSC_TSGO_BINARY` is exported by `ttsx` to its own descendants, so a build
 * launched under `ttsx` passed a binary down and a build launched any other way
 * did not. A published consumer exports no such variable, and neither does a
 * process that deliberately sheds the launcher's runtime state, and for those
 * the evaluator failed with `ttsc: typescript is required` before it read a
 * line of the config.
 *
 * The host has already resolved a compiler for the project it is linting, so
 * the answer is asked of the {@link configToolAnchors} rather than of the
 * environment. An explicit `TTSC_TSGO_BINARY` still wins, so an embedder that
 * pins a compiler keeps pinning it.
 *
 * Returning `undefined` leaves the child to resolve for itself, which is what
 * it did before: a project that cannot answer here could not answer there
 * either, and the child's own diagnostic is the one that names the missing
 * package.
 */
function resolveConfigTsgo(
  anchors: readonly string[],
  env: NodeJS.ProcessEnv,
): string | undefined {
  const explicit = env.TTSC_TSGO_BINARY?.trim();
  if (explicit) return explicit;
  for (const anchor of anchors) {
    const binary = tsgoBinaryFrom(anchor);
    if (binary !== undefined) return binary;
  }
  return undefined;
}

/**
 * The native compiler visible to a filename anchor, including the native alias.
 * ttsc owns selection; an unresolved anchor leaves the caller to try the next.
 */
function tsgoBinaryFrom(anchor: string): string | undefined {
  try {
    return resolveTsgo({ cwd: path.dirname(anchor), env: {} }).binary;
  } catch {
    // This anchor cannot see the compiler; the caller tries the next one.
    return undefined;
  }
}

/**
 * Resolves the isolated config evaluator launcher from the supplied anchors.
 *
 * An explicit override wins. Otherwise package-manifest resolution locates a
 * ttsc installation the anchors can see. The bare `ttsx` command is the final
 * fallback and requires a launcher available on PATH.
 */
function resolveTtsxLauncher(
  anchors: readonly string[],
  env: NodeJS.ProcessEnv,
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
  // Node reads the package scope of the asking module first, and refuses to
  // answer below a manifest that does not parse. A module directly inside
  // `node_modules` has no scope and sees the same installations.
  const unscoped = path.join(path.dirname(anchor), "node_modules", "ttsx.js");
  for (const issuer of [anchor, unscoped])
    try {
      // Only the manifest is exported, so the launcher is derived from where the
      // manifest resolved rather than requested as a subpath. Resolution is
      // anchored on the config being evaluated, which is how every other
      // resolution in this descriptor is anchored and picks the ttsc the project
      // actually installed.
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
 */
function runTraced(
  host: LintConfigHost,
  owner: string,
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions,
): ReturnType<LintConfigHost["run"]> {
  const observation = beginLintTrace();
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
 * A descriptor can run under Bun, while a JavaScript ttsx launcher requires
 * Node's synchronous module hooks. Probe candidates in the evaluator's actual
 * environment and directory; a host executable or a command name alone does not
 * prove that capability. Native launcher overrides retain their own entry.
 * Candidate observations are invocation-local, without stale runtime caching.
 */
function ttsxThroughNodeIfNeeded(
  binary: string,
  env: NodeJS.ProcessEnv,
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
 * Remove an evaluation temp directory without letting cleanup replace a result.
 *
 * This runs from a `finally`, so a throw here would surface instead of the
 * evaluation's own outcome — and on Windows a grandchild that inherited a
 * handle, or a scanner holding the file, can make removal fail. Leaving bytes
 * in the system temp directory is by far the lesser outcome.
 */
function removeEvaluationTempDir(directory: string): void {
  try {
    fs.rmSync(directory, { force: true, recursive: true });
  } catch {
    // Best effort.
  }
}
