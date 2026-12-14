import fs from "node:fs";
import path from "node:path";

import { readJsoncFile } from "../../../compiler/internal/project/readJsoncFile";

/**
 * Discover transitive workspace project `references` of `tsconfig` whose
 * packages expose TypeScript source under the active Node export conditions.
 *
 * `RuntimeDependencyPrebuild` normally warms only the dependency projects
 * recorded by a previous run (`.dependencies.json`), so the first cold start of
 * a monorepo app with many referenced workspace packages compiled each package
 * serially on its first import. Seeding the first run from declared project
 * `references` whose `package.json` actually resolves to TypeScript under the
 * active Node conditions (`--conditions` / `-C` from `execArgv` and
 * `NODE_OPTIONS`, plus Node's built-in conditions) lets prebuild workers start
 * compiling those packages immediately in parallel beside the entry build,
 * without wasting work on packages that only export compiled JavaScript under
 * the current conditions (samchon/ttsc#2122).
 *
 * @param tsconfig Entry project configuration path.
 * @param execArgv Node `process.execArgv` tokens for the current runtime.
 * @param nodeOptions Optional `NODE_OPTIONS` environment string.
 * @returns Deduplicated absolute paths of referenced workspace `tsconfig` files
 *   likely to be loaded from TypeScript source at runtime.
 * @evidence contracts/common.md#principled-implementation Only existing transitive project references outside `node_modules` whose package manifest exposes a non-declaration TypeScript target under the actual active Node export conditions are selected.
 * @evidence contracts/common.md#clear-and-simple-design Condition extraction, transitive reference walking and package-export target inspection are small, self-contained helpers in one module.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package name or condition name such as `development` is hardcoded: active conditions come from Node argv/environment and target extensions come from each package's actual `exports` or `main`.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains why cold-start prebuilding seeds from `references`, how active conditions prevent wasted builds, and the return contract.
 * @evidence contracts/portability.md#os-neutral-implementation Native `node:path` resolution and `fs.statSync` handle project reference paths and package boundaries across Windows and POSIX without shell parsing.
 * @evidence contracts/performance.md#efficient-algorithms Breadth-first/stack traversal visits each distinct referenced config at most once with a visited set; manifests and configs are small JSON reads.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Discovery runs once when no prior dependency record exists; the hint store owns cross-run persistence.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the returned array of config paths survives the call; visited sets and parsed manifests are call-local.
 */
export function workspaceReferenceDependencies(
  tsconfig: string,
  execArgv: readonly string[],
  nodeOptions?: string,
): string[] {
  const entry = path.resolve(tsconfig);
  const customConditions = activeCustomNodeConditions(execArgv, nodeOptions);
  const importConditions = new Set<string>([
    "node",
    "import",
    "default",
    "module-sync",
    ...customConditions,
  ]);
  const requireConditions = new Set<string>([
    "node",
    "require",
    "default",
    "module-sync",
    ...customConditions,
  ]);
  const conditionSets = [importConditions, requireConditions] as const;
  const visited = new Set<string>([entry]);
  const queue = [entry];
  const discovered: string[] = [];

  while (queue.length !== 0) {
    const current = queue.pop()!;
    let declared: { references?: unknown };
    try {
      const parsed = readJsoncFile(current);
      declared =
        typeof parsed === "object" && parsed !== null
          ? (parsed as { references?: unknown })
          : {};
    } catch {
      continue;
    }
    if (!Array.isArray(declared.references)) continue;
    const baseDir = path.dirname(current);
    for (const ref of declared.references) {
      if (
        typeof ref !== "object" ||
        ref === null ||
        typeof (ref as { path?: unknown }).path !== "string"
      )
        continue;
      const resolved = resolveReferencedConfig(
        path.resolve(baseDir, (ref as { path: string }).path),
      );
      if (resolved === undefined || visited.has(resolved)) continue;
      visited.add(resolved);
      if (containsNodeModulesSegment(resolved)) continue;
      queue.push(resolved);
      if (packageExportsTypeScriptSource(path.dirname(resolved), conditionSets))
        discovered.push(resolved);
    }
  }

  return discovered;
}

/** Resolve a tsconfig `references[].path` target to its existing config file. */
function resolveReferencedConfig(target: string): string | undefined {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (stat === undefined) return undefined;
  if (stat.isFile()) return path.resolve(target);
  if (stat.isDirectory()) {
    const candidate = path.join(target, "tsconfig.json");
    if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile())
      return path.resolve(candidate);
  }
  return undefined;
}

/** Whether `filePath` traverses a `node_modules` path segment. */
function containsNodeModulesSegment(filePath: string): boolean {
  return filePath
    .split(/[\\/]/)
    .some((segment) => segment.toLowerCase() === "node_modules");
}

/**
 * Custom Node export conditions supplied via `--conditions` / `-C` flags in
 * `execArgv` or `NODE_OPTIONS`.
 */
function activeCustomNodeConditions(
  execArgv: readonly string[],
  nodeOptions?: string,
): Set<string> {
  const conditions = new Set<string>();
  const tokens = [...execArgv, ...tokenizeNodeOptions(nodeOptions ?? "")];
  for (let index = 0; index < tokens.length; ++index) {
    const token = tokens[index]!;
    let value: string | undefined;
    if (token.startsWith("--conditions="))
      value = token.slice("--conditions=".length);
    else if (token.startsWith("-C=")) value = token.slice("-C=".length);
    else if (
      (token === "--conditions" || token === "-C") &&
      index + 1 < tokens.length
    ) {
      value = tokens[++index];
    }
    if (value !== undefined) {
      for (const part of value.split(",")) {
        const trimmed = part.trim();
        if (trimmed.length !== 0) conditions.add(trimmed);
      }
    }
  }
  return conditions;
}

/** Split `NODE_OPTIONS` into argument tokens, honoring simple quotes. */
function tokenizeNodeOptions(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < input.length; ++index) {
    const ch = input[index]!;
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else if (ch === "\\" && quote === '"' && index + 1 < input.length)
        current += input[++index]!;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length !== 0) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.length !== 0) tokens.push(current);
  return tokens;
}

/**
 * Whether the package owning `configDir` exposes any non-declaration TypeScript
 * source entry under `conditions`.
 */
function packageExportsTypeScriptSource(
  configDir: string,
  conditionSets: readonly ReadonlySet<string>[],
): boolean {
  const manifestPath = findNearestPackageJson(configDir);
  if (manifestPath === undefined) return false;
  let manifest: { exports?: unknown; main?: unknown };
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return false;
    manifest = parsed as { exports?: unknown; main?: unknown };
  } catch {
    return false;
  }
  if (manifest.exports !== undefined)
    return conditionSets.some((conditions) =>
      exportsReachTypeScript(manifest.exports, conditions),
    );
  return (
    typeof manifest.main === "string" && isExecutableTypeScript(manifest.main)
  );
}

/**
 * Locate the nearest `package.json` at or above `directory`, without crossing
 * `node_modules`.
 */
function findNearestPackageJson(directory: string): string | undefined {
  let current = path.resolve(directory);
  for (let depth = 0; depth < 3; ++depth) {
    const candidate = path.join(current, "package.json");
    if (fs.statSync(candidate, { throwIfNoEntry: false })?.isFile())
      return candidate;
    const parent = path.dirname(current);
    if (parent === current || path.basename(parent) === "node_modules") break;
    current = parent;
  }
  return undefined;
}

/**
 * Evaluate a `package.json` `exports` value under `conditions` and report
 * whether any subpath resolves first to an executable TypeScript source.
 */
function exportsReachTypeScript(
  value: unknown,
  conditions: ReadonlySet<string>,
): boolean {
  if (typeof value === "string") return isExecutableTypeScript(value);
  if (Array.isArray(value)) {
    for (const entry of value) {
      const target = resolveExportTarget(entry, conditions);
      if (target === null) return false;
      if (target !== undefined) return isExecutableTypeScript(target);
    }
    return false;
  }
  if (typeof value !== "object" || value === null) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return false;
  // Subpath map: keys start with `.`
  if (entries.every(([key]) => key.startsWith("."))) {
    return entries.some(([, subpathTarget]) => {
      const resolved = resolveExportTarget(subpathTarget, conditions);
      return typeof resolved === "string" && isExecutableTypeScript(resolved);
    });
  }
  // Conditional map at root
  const resolved = resolveExportTarget(value, conditions);
  return typeof resolved === "string" && isExecutableTypeScript(resolved);
}

/**
 * Resolve one `exports` target (string, null block, fallback array, or nested
 * condition object) under `conditions` using Node's first-matching-key rule.
 * Returns `null` when a matched condition explicitly blocks resolution, or
 * `undefined` when no condition matched.
 */
function resolveExportTarget(
  value: unknown,
  conditions: ReadonlySet<string>,
): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const target = resolveExportTarget(entry, conditions);
      if (target === null) return null;
      if (target !== undefined) return target;
    }
    return undefined;
  }
  if (typeof value !== "object") return undefined;
  for (const [key, nested] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!conditions.has(key)) continue;
    const target = resolveExportTarget(nested, conditions);
    if (target === null) return null;
    if (target !== undefined) return target;
  }
  return undefined;
}

/**
 * Whether `target` names a TypeScript source file (excluding `.d.*`
 * declarations).
 */
function isExecutableTypeScript(target: string): boolean {
  const lower = target.toLowerCase();
  if (/\.d\.[cm]?ts$/.test(lower)) return false;
  return /\.(?:[cm]?ts|tsx)$/.test(lower);
}
