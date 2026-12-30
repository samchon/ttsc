import { Buffer } from "node:buffer";
import path from "node:path";
import {
  observeConfigCandidate,
  validatePluginEntryKeys,
} from "ttsc/internal/config-input";
import { ConfigJsonText } from "ttsc/tsconfig";

import type { ITtscLintPluginConfig } from "../structures";
import type { SelectedConfig } from "./configCache";
import { withHostInputs } from "./configEvaluatorFailure";

/**
 * Discovery inputs forwarded from the ttsc plugin factory context.
 *
 * @evidence contracts/common.md#principled-implementation Captures the exact path anchors and plugin entry fields that govern config-file discovery.
 * @evidence contracts/common.md#clear-and-simple-design Narrow structural input avoids coupling discovery helpers to descriptor assembly or evaluator types.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Contains only caller-supplied context values with no ambient overrides.
 * @evidence contracts/common.md#meaningful-documentation States the discovery role of the narrowed factory context.
 */
export type LintConfigDiscoveryContext = {
  cwd: string;
  plugin: ITtscLintPluginConfig;
  pluginConfigDir?: string;
  projectRoot: string;
  tsconfig: string;
};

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
const ALLOWED_ENTRY_KEYS = new Set<string>([
  "enabled",
  "transform",
  "configFile",
]);

/**
 * Mirror native discovery and fingerprint every candidate before selecting. A
 * candidate that cannot be read ends the search, because the walk would take a
 * farther config in its place.
 *
 * @evidence contracts/common.md#principled-implementation Walks candidate origins in native precedence order, observing every probed file before selecting or reporting conflicts.
 * @evidence contracts/common.md#clear-and-simple-design Single discovery owner keeps upward search, explicit configFile handling and host-input recording together.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses actual filesystem observations via observeConfigCandidate without skipping unreadable or conflicting configs.
 * @evidence contracts/common.md#meaningful-documentation Explains native parity and why unreadable candidates halt the upward walk.
 */
export function discoverLintConfigFile(
  context: LintConfigDiscoveryContext,
  read?: (file: string) => Uint8Array,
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
 *
 * @evidence contracts/common.md#principled-implementation Delegates entry validation to the shared deterministic validatePluginEntryKeys helper with lint's allowed key set.
 * @evidence contracts/common.md#clear-and-simple-design Isolates tsconfig plugin-entry schema validation from config discovery and evaluation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects unknown inline keys explicitly rather than silently ignoring stale options.
 * @evidence contracts/common.md#meaningful-documentation Documents the allowed keys and migration rationale.
 */
export function rejectUnsupportedEntryKeys(entry: ITtscLintPluginConfig): void {
  validatePluginEntryKeys(
    "@ttsc/lint",
    entry as Record<string, unknown>,
    ALLOWED_ENTRY_KEYS,
    `Only "transform", "enabled", and "configFile" are accepted here; ` +
      `put lint rules, format, and contributors in a ` +
      `lint.config.{ts,cts,mts,js,cjs,mjs,json} file.`,
  );
}

/**
 * Base directory for resolving a relative `configFile` from the tsconfig plugin
 * entry. Mirrors the Go side (driver.PluginConfigBaseDir): the caller-declared
 * pluginConfigDir wins when present — the resolved tsconfig is then a generated
 * wrapper in a temp directory that no longer identifies the project — otherwise
 * the tsconfig directory, falling back to the working directory.
 *
 * @evidence contracts/common.md#principled-implementation Applies the same pluginConfigDir-over-tsconfig-over-cwd precedence as the native driver.
 * @evidence contracts/common.md#clear-and-simple-design Single base-directory helper shared by discovery and evaluation cache resolution roots.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Resolves strictly from supplied context paths without ambient cwd assumptions.
 * @evidence contracts/common.md#meaningful-documentation Explains precedence and parity with driver.PluginConfigBaseDir.
 */
export function pluginConfigBaseDir(
  context: LintConfigDiscoveryContext,
): string {
  if (context.pluginConfigDir) {
    return path.resolve(context.cwd ?? ".", context.pluginConfigDir);
  }
  return tsconfigBaseDir(context);
}

/**
 * Reports whether a discovered JSON config file provably declares neither a
 * `plugins` map nor an `extends` chain and therefore needs no subprocess
 * evaluator.
 *
 * @evidence contracts/common.md#principled-implementation Parses the already-observed JSON bytes with ConfigJsonText and falls back to evaluation on parse errors or any plugins/extends field.
 * @evidence contracts/common.md#clear-and-simple-design Pure predicate over SelectedConfig avoiding redundant disk reads or subprocess launches.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Treats malformed JSON and extends chains as undecidable so errors and inherited contributors are never skipped.
 * @evidence contracts/common.md#meaningful-documentation States exact shortcut preconditions and error fallback behavior.
 */
export function jsonConfigDeclaresNoContributor({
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
 * Reads the optional `configFile` key from the tsconfig plugin entry. It is the
 * only lint-specific key the entry accepts; when present it overrides
 * auto-discovery of the lint config file.
 */
function readConfigFileOption(
  context: LintConfigDiscoveryContext,
): string | undefined {
  const value = (context.plugin as { configFile?: unknown }).configFile;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`@ttsc/lint: "configFile" must be a non-empty string path`);
  }
  return value;
}

function discoveryConfigBaseDirs(
  context: LintConfigDiscoveryContext,
): string[] {
  if (context.pluginConfigDir) {
    return [path.resolve(context.cwd ?? ".", context.pluginConfigDir)];
  }
  const tsconfigDir = tsconfigBaseDir(context);
  const cwd = path.resolve(context.cwd ?? context.projectRoot);
  return tsconfigDir === cwd ? [tsconfigDir] : [tsconfigDir, cwd];
}

function tsconfigBaseDir(context: LintConfigDiscoveryContext): string {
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
