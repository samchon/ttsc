import path from "node:path";
import {
  DIRECTORY_INPUT_HASH,
  observeConfigCandidate,
} from "ttsc/internal/config-input";

import {
  MISSING_DIGEST,
  configEntryDigest,
  dependencyObservations,
  watchedPaths,
} from "./internal/configCache";
import { withHostInputs } from "./internal/configEvaluatorFailure";
import { defaultLintConfigHost } from "./internal/configToolchain";
import {
  discoverLintConfigFile,
  rejectUnsupportedEntryKeys,
} from "./internal/discoverLintConfig";
import {
  type LintConfigEvaluator,
  emptyEvaluation,
  evaluateConfigWithTtsx,
  readConfigPluginEntries,
} from "./internal/evaluateLintConfig";
import { normalizeContributors } from "./internal/normalizeContributors";
import type { ITtscLintPluginConfig } from "./structures";

export { evaluateConfigWithTtsx };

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
      unprovenInputs.add(input);
      continue;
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
