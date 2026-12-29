import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { ITtscLintPluginConfig } from "../structures";
import {
  type ConfigDependencyFingerprint,
  type ConfigPluginEntry,
  type ConfigPluginEvaluation,
  type SelectedConfig,
  configCacheKey,
  configDependenciesAreCurrent,
  normalizeConfigDependencyFingerprints,
  readConfigPluginCache,
  watchedPaths,
  writeConfigCache,
  writeNativeConfigCache,
} from "./configCache";
import {
  type ConfigEnvironment,
  mergeConfigEnvironments,
  normalizeConfigEnvironment,
} from "./configEnvironment";
import {
  configEvaluatorProcessFailure,
  readConfigEvaluatorFailure,
  withHostInputs,
} from "./configEvaluatorFailure";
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
} from "./configToolchain";
import { createConfigLoaderTempDirectory } from "./createConfigLoaderTempDirectory";
import {
  jsonConfigDeclaresNoContributor,
  pluginConfigBaseDir,
} from "./discoverLintConfig";
import { findNearestNodeModules } from "./findNearestNodeModules";

// Namespace becomes the rule-name prefix (`<ns>/<rule>`). Mirrors ESLint
// plugin namespace conventions: lowercase ASCII, digits, hyphens, and
// underscores; leading character must be alphabetic so the prefix never
// collides with a rule name that itself starts with a digit. Hyphens
// are encoded into underscores for the Go sub-package name (see
// `goSubpackageName`); the user-facing prefix keeps the original form.
const NAMESPACE_PATTERN = /^[a-z][a-z0-9_-]*$/;

/**
 * Factory context subset required to evaluate executable lint configs and
 * resolve tool launchers.
 *
 * @evidence contracts/common.md#principled-implementation Carries the compiler binary, project anchors and plugin config entry needed for isolated evaluation.
 * @evidence contracts/common.md#clear-and-simple-design Narrow type decouples config evaluation from descriptor construction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contains only supplied factory context fields with no hidden globals.
 * @evidence contracts/common.md#meaningful-documentation Describes the evaluation-specific subset of the plugin factory context.
 */
export type LintConfigEvaluationContext = {
  binary: string;
  cwd: string;
  dirname: string;
  filename: string;
  plugin: ITtscLintPluginConfig;
  pluginConfigDir?: string;
  projectRoot: string;
  tsconfig: string;
};

/**
 * What one evaluation of a config returns before validation. A typed base has a
 * project of its own, so its entry asks for another evaluation.
 *
 * @evidence contracts/common.md#principled-implementation Models raw evaluator output (dependencies, plugin or base-config entries, environment reads and optional value) prior to boundary validation.
 * @evidence contracts/common.md#clear-and-simple-design Separates untrusted evaluator payloads from validated ConfigPluginEvaluation values.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Keeps raw evaluator records explicit so validation cannot be bypassed.
 * @evidence contracts/common.md#meaningful-documentation States pre-validation ownership and typed-base continuation shape.
 */
export type LintConfigEvaluatorResult = {
  dependencies?: ConfigDependencyFingerprint[];
  entries?: (ConfigPluginEntry | { configFile: string; chain: string[] })[];
  environment?: ConfigEnvironment;
  value?: Record<string, unknown>;
};

/**
 * Where the answers for a descriptor come from. The declarations of this
 * package show it, so its types need no Node types in consumer projects.
 *
 * @evidence contracts/common.md#principled-implementation Abstracts config reading, caching opt-out, environment snapshot and isolated evaluation behind one boundary interface.
 * @evidence contracts/common.md#clear-and-simple-design Enables production ttsx evaluation and pure in-process unit testing to exercise identical cache and validation logic.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supplied evaluators pass through the same validation and freshness gates as subprocess runs.
 * @evidence contracts/common.md#meaningful-documentation Documents each injected capability and Node-type independence.
 */
export type LintConfigEvaluator = {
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

  /**
   * Reads the entry config, by default from the disk.
   *
   * @evidence contracts/common.md#principled-implementation Supplies raw entry bytes for single-read discovery and digest computation.
   * @evidence contracts/common.md#clear-and-simple-design Optional callback avoids filesystem I/O when callers inject bytes directly.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returned bytes undergo the same SHA-256 and JSON checks as disk reads.
   * @evidence contracts/common.md#meaningful-documentation States default disk-read fallback behavior.
   */
  readConfig?: (file: string) => Uint8Array;

  /**
   * Evaluates a config whose `extends` chain so far is `chain`, itself last.
   *
   * @evidence contracts/common.md#principled-implementation Executes one config module along its cycle-checked extends chain and returns raw observations.
   * @evidence contracts/common.md#clear-and-simple-design Keeps subprocess invocation injectable while evaluation orchestration owns caching and validation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Returns unvalidated payloads that the caller validates uniformly.
   * @evidence contracts/common.md#meaningful-documentation States the chain invariant with the target config last.
   */
  evaluate: (
    configPath: string,
    chain: readonly string[],
  ) => LintConfigEvaluatorResult;
};

/**
 * The evaluation of a config that nothing had to run.
 *
 * @evidence contracts/common.md#principled-implementation Returns an empty, fresh ConfigPluginEvaluation with empty dependency, entry and environment-read slices.
 * @evidence contracts/common.md#clear-and-simple-design Small constructor avoids sharing mutable empty arrays across calls.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Represents proven absence of contributors rather than a suppressed error.
 * @evidence contracts/common.md#meaningful-documentation Identifies the zero-work evaluation value.
 */
export function emptyEvaluation(): ConfigPluginEvaluation {
  return { dependencies: [], entries: [], environment: { reads: [] } };
}

/**
 * Extracts contributor plugin entries for a selected lint config, taking the
 * JSON shortcut when provably contributor-free and otherwise running the cached
 * isolated evaluator.
 *
 * @evidence contracts/common.md#principled-implementation Dispatches between the proven JSON shortcut and the validated, cache-backed evaluator pipeline.
 * @evidence contracts/common.md#clear-and-simple-design Single entry point for contributor extraction keeps shortcut and evaluator policy unified.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only skips evaluation when JSON bytes provably declare no plugins or extends.
 * @evidence contracts/common.md#meaningful-documentation Explains the stdout-isolation and shortcut rationale.
 */
export function readConfigPluginEntries(
  selected: SelectedConfig,
  context: LintConfigEvaluationContext,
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
  context: LintConfigEvaluationContext,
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
  return findNearestNodeModules.leadsToDirectory(source);
}

/**
 * Evaluate typed bases with their own project and merge base-first entries and
 * observed inputs. JavaScript and JSON bases remain in their containing
 * evaluator. A call-owned memo avoids evaluating the same typed base twice; no
 * result escapes the validated aggregate config cache.
 */
function evaluateConfigPlugins(
  configPath: string,
  context: LintConfigEvaluationContext,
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
  context: LintConfigEvaluationContext,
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
