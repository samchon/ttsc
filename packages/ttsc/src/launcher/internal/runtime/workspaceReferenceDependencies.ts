import fs from "node:fs";
import path from "node:path";

import { isDeclarationFile } from "../../../compiler/internal/isDeclarationFile";
import { LexicalResolverThread } from "../../../compiler/internal/project/LexicalResolverThread";
import { projectReferenceConfig } from "../../../compiler/internal/project/projectReferenceConfig";
import { readJsoncFile } from "../../../compiler/internal/project/readJsoncFile";
import { ConfigJsonText } from "../../../internal/ConfigJsonText";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { resolvePackageTarget } from "../../../internal/resolvePackageTarget";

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
 * the current conditions (samchon/ttsc#2122). An unreadable hint skips that
 * branch. A link back to an ancestor stops the branch, while sibling aliases
 * can select different packages through their own paths (#3472).
 *
 * @param tsconfig Entry project configuration path.
 * @param execArgv Node `process.execArgv` tokens for the current runtime.
 * @param nodeOptions Optional `NODE_OPTIONS` environment string.
 * @returns Deduplicated absolute paths of referenced workspace `tsconfig` files
 *   likely to be loaded from TypeScript source at runtime.
 * @evidence contracts/common.md#principled-implementation Only existing transitive project references outside `node_modules` whose package manifest exposes a non-declaration TypeScript target under the actual active Node export conditions are selected.
 * @evidence contracts/common.md#clear-and-simple-design The lexical resolver supplies startup switches. Plugin loading and workspace discovery share the package target algorithm.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package name or condition name such as `development` is hardcoded: active conditions come from Node argv/environment and target extensions come from each package's actual `exports` or `main`.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains why cold-start prebuilding seeds from `references`, how active conditions prevent wasted builds, and the return contract.
 * @evidence contracts/portability.md#os-neutral-implementation Project references use compiler separators. Native realpath follows directory links and junctions. Package targets resolve relative to a file URL before inspecting their native filename.
 * @evidence contracts/performance.md#efficient-algorithms Each distinct path needs at most one physical resolution and three manifest probes. Stack exit marks keep ancestor checks constant time. A selected manifest is parsed once per config and its branches inspected under at most two sets of active conditions.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Discovery runs once when no prior dependency record exists; the hint store owns cross-run persistence.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the returned array of config paths survives the call; visited sets and parsed manifests are call-local.
 */
export function workspaceReferenceDependencies(
  tsconfig: string,
  execArgv: readonly string[],
  nodeOptions?: string,
): string[] {
  const entry = path.resolve(tsconfig);
  const conditions = activeNodeConditions(execArgv, nodeOptions);
  const conditionSets = [
    new Set([...conditions, "import"]),
    new Set([...conditions, "require"]),
  ];
  // null marks a consumed or invalid spelling. A cycle is local to the
  // active branch, so keep its target available to another branch.
  const visited = new Map<string, string | null>([[entry, null]]);
  const active = new Set<string>();
  const stack: ({ current: string; physical: string } | { end: string })[] = [];
  try {
    stack.push({ current: entry, physical: nativeRealpath(entry) });
  } catch {
    return [];
  }
  const discovered: string[] = [];

  while (stack.length !== 0) {
    const next = stack.pop()!;
    if ("end" in next) {
      active.delete(next.end);
      continue;
    }
    const { current, physical } = next;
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
    active.add(physical);
    stack.push({ end: physical });
    const baseDir = path.dirname(current);
    for (const ref of declared.references) {
      const resolved = projectReferenceConfig(baseDir, ref);
      if (resolved === undefined) continue;
      const known = visited.get(resolved);
      if (known === null) continue;
      const target = known ?? physicalReference(resolved);
      if (target === null || active.has(target)) {
        if (known === undefined) visited.set(resolved, target);
        continue;
      }
      visited.set(resolved, null);
      stack.push({ current: resolved, physical: target });
      if (packageExportsTypeScriptSource(path.dirname(resolved), conditionSets))
        discovered.push(resolved);
    }
  }

  return discovered;
}

/** An invalid path or failed lookup cannot veto another workspace hint. */
function physicalReference(file: string): string | null {
  if (file.split(/[\\/]/).some((part) => part.toLowerCase() === "node_modules"))
    return null;
  try {
    return fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      ? nativeRealpath(file)
      : null;
  } catch {
    return null;
  }
}

/**
 * Both built-ins are enabled on supported Node releases. Startup switches apply
 * in order. An explicit custom condition of the same name survives disabling
 * the built-in (#3372).
 */
function activeNodeConditions(
  execArgv: readonly string[],
  nodeOptions?: string,
): string[] {
  const prefix = "--conditions=";
  const conditions = ["node", "default"];
  let addons = true;
  let sync = true;
  for (const option of LexicalResolverThread.options(undefined, {
    allowed: new Set(),
    execArgv,
    nodeOptions,
  })) {
    if (option.startsWith(prefix)) conditions.push(option.slice(prefix.length));
    else if (option.endsWith("-addons")) addons = option === "--addons";
    else if (option.endsWith("-require-module"))
      sync = !option.startsWith("--no-");
  }
  if (addons) conditions.push("node-addons");
  if (sync) conditions.push("module-sync");
  return conditions;
}

/**
 * Whether the package owning `configDir` exposes any non-declaration TypeScript
 * source entry under `conditions`.
 */
function packageExportsTypeScriptSource(
  configDir: string,
  conditionSets: readonly ReadonlySet<string>[],
): boolean {
  let file: string | undefined;
  let manifest: { exports?: unknown; main?: unknown };
  try {
    file = findNearestPackageJson(configDir);
    if (file === undefined) return false;
    const parsed = ConfigJsonText.parse(fs.readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return false;
    manifest = parsed as { exports?: unknown; main?: unknown };
  } catch {
    return false;
  }
  if (manifest.exports != null)
    return exportsReachTypeScript(manifest.exports, conditionSets, file);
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
 * Try each declared subpath under import and require conditions. A rejected
 * request gives no prebuild hint, but another subpath can still load source. As
 * the request is unknown, patterns can only suggest a file by their suffix.
 */
function exportsReachTypeScript(
  value: unknown,
  conditionSets: readonly ReadonlySet<string>[],
  manifest: string,
): boolean {
  const directory = path.dirname(manifest);
  const reachesSource = (target: unknown): boolean => {
    for (const conditions of conditionSets) {
      try {
        const file = resolvePackageTarget(
          target,
          conditions,
          directory,
          manifest,
        );
        if (typeof file === "string" && isExecutableTypeScript(file))
          return true;
      } catch {
        // An invalid target can block just one of the two request modes.
      }
      if (typeof target === "string") break;
    }
    return false;
  };
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return reachesSource(value);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!keys.some((key) => key.startsWith("."))) return reachesSource(value);
  if (!keys.every((key) => key.startsWith("."))) return false;
  return keys.some(
    (key) =>
      (key === "." ||
        (key.startsWith("./") &&
          key.indexOf("*") === key.lastIndexOf("*") &&
          !key.endsWith("/"))) &&
      reachesSource(record[key]),
  );
}

/** Whether a TypeScript target can supply executable code. */
function isExecutableTypeScript(target: string): boolean {
  return /\.(?:[cm]?ts|tsx)$/i.test(target) && !isDeclarationFile(target);
}
