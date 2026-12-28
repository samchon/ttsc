import { createRequire } from "node:module";
import path from "node:path";

import { hasErrorCode } from "./core/hasErrorCode";
import {
  ORIGINAL_WORKER_TRANSFORMER_KEY,
  WORKER_TRANSFORM_EVIDENCE_KEY,
  buildTransformEvidence,
  runWithTransformEvidence,
} from "./core/transformEvidence";

const nodeRequire = createRequire(import.meta.url);

interface OriginalWorkerTransformer {
  transform: (...args: unknown[]) => Promise<unknown>;
  getCacheKey?: (config: unknown, options?: unknown) => string;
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
  const project =
    typeof projectRoot === "string" && projectRoot.length !== 0
      ? createRequire(path.join(path.resolve(projectRoot), "package.json"))
      : undefined;
  if (project !== undefined) {
    let resolved: string | undefined;
    try {
      resolved = project.resolve(specifier);
    } catch (error) {
      // Only a project that lacks the worker takes the adapter's own. A package
      // that closes the path is there, and reports that itself (#3628).
      if (!hasErrorCode(error, "MODULE_NOT_FOUND")) throw error;
    }
    // A worker that is there and fails to start says so itself.
    if (resolved !== undefined)
      return project(resolved) as OriginalWorkerTransformer;
  }
  return nodeRequire(specifier) as OriginalWorkerTransformer;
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
 * @evidence contracts/performance.md#efficient-algorithms Resolution uses Node's module cache and each transform performs constant evidence attachment work beyond the original worker.
 * @evidence contracts/performance.md#reuse-equivalent-work The wrapper carries the module's exact input evidence so cache reuse can later be validated per result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Evidence lives only in the transform response and its async call context until Metro stores or discards it.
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
