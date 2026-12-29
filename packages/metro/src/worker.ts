import { createRequire } from "node:module";
import path from "node:path";

import {
  ORIGINAL_WORKER_TRANSFORMER_KEY,
  WORKER_TRANSFORM_EVIDENCE_KEY,
  buildTransformEvidence,
  runWithTransformEvidence,
} from "./core/transformEvidence";

const nodeRequire = createRequire(import.meta.url);
const MAX_PROJECT_REQUIRES = 16;
const MAX_RESOLVED_WORKERS = 64;
const projectRequires = new Map<string, NodeJS.Require>();
const resolvedWorkers = new Map<
  string,
  { load: NodeJS.Require; target: string }
>();

interface OriginalWorkerTransformer {
  transform: (...args: unknown[]) => Promise<unknown>;
  getCacheKey?: (config: unknown, options?: unknown) => string;
}

function projectRequireFor(resolvedRoot: string): NodeJS.Require {
  const existing = projectRequires.get(resolvedRoot);
  if (existing !== undefined) {
    projectRequires.delete(resolvedRoot);
    projectRequires.set(resolvedRoot, existing);
    return existing;
  }
  const created = createRequire(path.join(resolvedRoot, "package.json"));
  if (projectRequires.size >= MAX_PROJECT_REQUIRES) {
    projectRequires.delete(projectRequires.keys().next().value!);
  }
  projectRequires.set(resolvedRoot, created);
  return created;
}

function rememberResolvedWorker(
  key: string,
  entry: { load: NodeJS.Require; target: string },
): void {
  resolvedWorkers.delete(key);
  if (resolvedWorkers.size >= MAX_RESOLVED_WORKERS) {
    resolvedWorkers.delete(resolvedWorkers.keys().next().value!);
  }
  resolvedWorkers.set(key, entry);
}

function loadOriginalTransformer(
  config: unknown,
  projectRoot?: string,
): OriginalWorkerTransformer {
  const declared =
    typeof config === "object" && config !== null
      ? (config as Record<string, unknown>)[ORIGINAL_WORKER_TRANSFORMER_KEY]
      : undefined;
  const specifier =
    typeof declared === "string" && declared.length !== 0
      ? declared
      : "metro-transform-worker";
  if (path.isAbsolute(specifier)) {
    return nodeRequire(specifier) as OriginalWorkerTransformer;
  }
  const resolvedRoot =
    typeof projectRoot === "string" && projectRoot.length !== 0
      ? path.resolve(projectRoot)
      : "";
  const cacheKey = `${specifier}\0${resolvedRoot}`;
  const cached = resolvedWorkers.get(cacheKey);
  if (cached !== undefined) {
    resolvedWorkers.delete(cacheKey);
    resolvedWorkers.set(cacheKey, cached);
    return cached.load(cached.target) as OriginalWorkerTransformer;
  }
  const project =
    resolvedRoot.length !== 0 ? projectRequireFor(resolvedRoot) : undefined;
  let failure: unknown;
  if (project !== undefined) {
    try {
      const target = project.resolve(specifier);
      rememberResolvedWorker(cacheKey, { load: project, target });
      return project(target) as OriginalWorkerTransformer;
    } catch (error) {
      // The adapter's own copy runs instead, if there is one.
      failure = error;
    }
  }
  let own: string;
  try {
    own = nodeRequire.resolve(specifier);
  } catch (error) {
    // Without a copy, the user reads why the project's worker failed (#3628).
    throw failure ?? error;
  }
  rememberResolvedWorker(cacheKey, { load: nodeRequire, target: own });
  return nodeRequire(own) as OriginalWorkerTransformer;
}

/**
 * Wrap Metro's worker transformer so every result carries per-module evidence.
 *
 * Delegates to the original `transformerPath` module captured by
 * {@link withTtsc}, runs it inside one async evidence slot and attaches the
 * recorded evidence to the returned transform response. Metro serializes that
 * response into its cache stores, where wrapped stores validate the evidence on
 * later reads.
 *
 * @evidence contracts/common.md#principled-implementation Delegates transformation to the configured worker module and attaches only the evidence recorded for this call, preserving the original response fields.
 * @evidence contracts/common.md#clear-and-simple-design One wrapper resolves the original worker, scopes evidence creation and adds the transport field.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing transformation evidence receives a default empty evidence record; no cached result is fabricated or trusted here.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains delegation, per-call evidence attachment and cache-store handoff.
 * @evidence contracts/portability.md#os-neutral-implementation Absolute original paths load directly and bare specifiers resolve through Node's project-root createRequire on every supported OS.
 * @evidence contracts/performance.md#efficient-algorithms Bounded LRU caches memoize per-root require instances and bare-specifier resolutions so repeated transforms hit Node's module cache directly with constant evidence attachment work.
 * @evidence contracts/performance.md#reuse-equivalent-work Repeated calls for the same worker specifier and project root reuse the resolved target path without re-running createRequire or module-path walks, while carrying the module's exact input evidence for cache validation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Evidence lives only in the transform response and its async call context until Metro stores or discards it. Worker-resolution memos are capped at 16 project roots and 64 specifier targets.
 */
export async function transform(
  config: Record<string, unknown>,
  projectRoot: string,
  projectRelativePath: string,
  data: Buffer,
  options: Record<string, unknown>,
  assetUrlPath?: string,
): Promise<Record<string, unknown>> {
  const original = loadOriginalTransformer(config, projectRoot);
  const slot: { evidence?: ReturnType<typeof buildTransformEvidence> } = {};
  const result = await runWithTransformEvidence(slot, () =>
    original.transform(
      config,
      projectRoot,
      projectRelativePath,
      data,
      options,
      assetUrlPath,
    ),
  );
  return {
    ...(typeof result === "object" && result !== null
      ? (result as Record<string, unknown>)
      : {}),
    [WORKER_TRANSFORM_EVIDENCE_KEY]:
      slot.evidence ?? buildTransformEvidence(undefined, undefined, false),
  };
}

/**
 * Delegate Metro's worker cache key to the configured worker transformer.
 *
 * The original worker contributes its file identities and folds the configured
 * Babel transformer key, which includes this adapter's static project key.
 *
 * @evidence contracts/common.md#principled-implementation Calls the original worker module's optional getCacheKey with the same config and options and returns its string or an empty contribution when absent.
 * @evidence contracts/common.md#clear-and-simple-design One wrapper keeps original worker key ownership while exposing this adapter as Metro's transformerPath.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A missing callback contributes the documented empty key instead of crashing or inventing a secret.
 * @evidence contracts/common.md#meaningful-documentation Native prose states delegation and absent-callback behavior.
 * @evidence contracts/portability.md#os-neutral-implementation Uses the same absolute/bare module loading rules as transform on every platform.
 * @evidence contracts/performance.md#efficient-algorithms Delegates key computation once without duplicating hashing or resolution logic.
 * @evidence contracts/performance.md#reuse-equivalent-work Preserves the original worker's cache-key contributions for reuse decisions.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Returns the original string and retains no state beyond Node module caches.
 */
export function getCacheKey(
  config: Record<string, unknown>,
  options?: { projectRoot?: string },
): string {
  const original = loadOriginalTransformer(config, options?.projectRoot);
  return typeof original.getCacheKey === "function"
    ? String(original.getCacheKey(config, options) ?? "")
    : "";
}
