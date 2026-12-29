import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  DIRECTORY_INPUT_HASH,
  observeConfigCandidate,
} from "ttsc/internal/config-input";
import { ConfigJsonText } from "ttsc/tsconfig";

import {
  type ConfigDependencyFingerprint,
  type ConfigPluginEntry,
  type ConfigPluginEvaluation,
  MISSING_DIGEST,
  type SelectedConfig,
  configCacheKey,
  configDependenciesAreCurrent,
  configEntryDigest,
  dependencyObservations,
  normalizeConfigDependencyFingerprints,
  readConfigPluginCache,
  watchedPaths,
  writeConfigCache,
  writeNativeConfigCache,
} from "./internal/configCache";
import {
  type ConfigEnvironment,
  mergeConfigEnvironments,
  normalizeConfigEnvironment,
} from "./internal/configEnvironment";
import {
  configEvaluatorProcessFailure,
  readConfigEvaluatorFailure,
  withHostInputs,
} from "./internal/configEvaluatorFailure";
import {
  type LintConfigHost,
  configModuleOption,
  configToolAnchors,
  defaultLintConfigHost,
  linkNearestNodeModules,
  listProjectSources,
  nodeConfigLoaderEnv,
  removeEvaluationTempDir,
  resolveConfigTsgo,
  resolveTtsxLauncher,
  runTraced,
  ttsxThroughNodeIfNeeded,
} from "./internal/configToolchain";
import { createConfigLoaderTempDirectory } from "./internal/createConfigLoaderTempDirectory";
import { findNearestNodeModules } from "./internal/findNearestNodeModules";
import { normalizeContributors } from "./internal/normalizeContributors";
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

const ABSENT_CANDIDATE: observeConfigCandidate.Result = {
  kind: "absent",
  hash: null,
  realpath: null,
};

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
