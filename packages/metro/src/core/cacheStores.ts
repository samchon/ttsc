import type { TtscTransformFilesystemOperations } from "@ttsc/unplugin/api";
import os from "node:os";
import path from "node:path";

import type { MetroCacheStore } from "./MetroCacheStore";
import { TransformEvidenceValidator } from "./TransformEvidenceValidator";
import { TransformFactStore } from "./TransformFactStore";
import { resolveFingerprintBase } from "./fingerprint";
import {
  type TransformEvidence,
  WORKER_TRANSFORM_EVIDENCE_KEY,
} from "./transformEvidence";

// Reapplying withTtsc can change the project or permission. Keep one
// validator over the raw store even across copies of the adapter (#2185).
const wrapper = Symbol.for("@ttsc/metro/cache-store/v1");

interface StoreBinding {
  store: MetroCacheStore;
  base: string;
  runExternalCode: boolean | undefined;

  /** Older copies cannot validate undeclared reads or retire pending writes. */
  version?: 2;
  filesystem?: TtscTransformFilesystemOperations;
  environment?: NodeJS.ProcessEnv;
  /** Absent in a binding of an adapter copy that stored facts in entries. */
  facts?: TransformFactStore;
}

/**
 * Check the worker record before packing replaces its version and copies its
 * environment (#3270). The reader still validates each input state.
 */
function canPack(value: object): value is TransformEvidence {
  const record = value as Record<string, unknown>;
  if (
    Array.isArray(value) ||
    record.version !== 1 ||
    "volatile" in record ||
    !Array.isArray(record.inputs) ||
    typeof record.environment !== "object" ||
    record.environment === null ||
    Array.isArray(record.environment)
  )
    return false;
  for (const input of record.inputs)
    if (typeof input !== "object" || input === null || Array.isArray(input))
      return false;
  const digest = (text: unknown) =>
    typeof text === "string" && /^[0-9a-f]{64}$/.test(text);
  return (
    (record.wholeEnvironment === undefined ||
      digest(record.wholeEnvironment)) &&
    Object.values(record.environment).every(digest)
  );
}

function wrapStore(
  candidate: MetroCacheStore & { [wrapper]?: StoreBinding },
  base: string,
  runExternalCode: boolean | undefined,
  validator: TransformEvidenceValidator,
  filesystem?: TtscTransformFilesystemOperations,
  environment?: NodeJS.ProcessEnv,
): MetroCacheStore {
  const prior = candidate[wrapper];
  if (
    prior?.version === 2 &&
    prior.base === base &&
    prior.runExternalCode === runExternalCode &&
    (filesystem === undefined || prior.filesystem === filesystem) &&
    (environment === undefined || prior.environment === environment)
  )
    return candidate;
  const store = prior?.store ?? candidate;
  const facts =
    prior?.version === 2 && prior.facts !== undefined
      ? prior.facts
      : new TransformFactStore(store);
  const wrapped: MetroCacheStore = {
    ...(typeof store.name === "string" ? { name: store.name } : {}),
    async get(key: Buffer) {
      let value = store.get(key);
      if (typeof (value as PromiseLike<unknown> | null)?.then === "function")
        value = await value;
      if (value === null || value === undefined) return value;
      if (typeof value !== "object") return null;
      // A store can reuse its result object as soon as we yield (#3271).
      const entry: Record<string, unknown> = { ...value };
      const evidence = await facts.read(entry[WORKER_TRANSFORM_EVIDENCE_KEY]);
      if (evidence === undefined || !(await validator.holds(evidence)))
        return null;
      entry[WORKER_TRANSFORM_EVIDENCE_KEY] = evidence;
      return entry;
    },
    async set(key: Buffer, value: unknown) {
      const evidence =
        typeof value === "object" && value !== null
          ? (value as Record<string, unknown>)[WORKER_TRANSFORM_EVIDENCE_KEY]
          : undefined;
      // Another worker's result carries no evidence, and no read serves it.
      if (typeof evidence !== "object" || evidence === null)
        return await store.set(key, value);
      if (!canPack(evidence)) return;
      const destination = Buffer.from(key);
      const entry: Record<string, unknown> = { ...(value as object) };
      const epoch = facts.epoch;
      const stored = await facts.write(evidence);
      if (epoch !== facts.epoch) return;
      entry[WORKER_TRANSFORM_EVIDENCE_KEY] = stored;
      await store.set(destination, entry);
    },
    clear() {
      facts.clear();
      return store.clear?.();
    },
  };
  Object.defineProperty(wrapped, wrapper, {
    value: {
      version: 2,
      store,
      base,
      runExternalCode,
      facts,
      ...(filesystem === undefined ? {} : { filesystem }),
      ...(environment === undefined ? {} : { environment }),
    } satisfies StoreBinding,
  });
  return wrapped;
}

/**
 * Wrap Metro cache stores so results without current module evidence miss.
 *
 * Supports Metro's array, factory-function and omitted default cache-store
 * shapes. Each wrapped store validates the per-module evidence attached by the
 * worker transformer before returning a cached result and refuses to persist
 * results whose transform declared volatile output. The stores of one
 * configuration validate together (`TransformEvidenceValidator`), and each
 * keeps the facts its entries share once (`TransformFactStore`). The wrapper
 * takes the module's fields and the write key's bytes before waiting for facts.
 * Nested output values remain shared with Metro.
 *
 * @evidence contracts/common.md#principled-implementation Array, factory and default stores check the worker protocol before encoding. Volatile or unsupported records cannot become current entries. Reads validate each recorded input before a hit.
 * @evidence contracts/common.md#clear-and-simple-design One owner normalizes array/function/omitted cache-store shapes and connects each store to its facts and the shared validator.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed, missing or stale evidence returns a cache miss instead of trusting project-wide key membership; wrapping twice preserves one wrapper.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains supported store shapes, shared validation and volatile refusal.
 * @evidence contracts/portability.md#os-neutral-implementation Node path and os temp directory supply Metro's default store root; validation delegates native path/environment handling to its owners.
 * @evidence contracts/performance.md#efficient-algorithms One shallow copy keeps a module's fields together through validation or publication. Reads in flight observe each distinct input once and a write encodes each fact once.
 * @evidence contracts/performance.md#reuse-equivalent-work A cached transform result is reused exactly when its recorded module evidence still matches current inputs and environment.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Input witnesses live as long as the wrapped stores, one per distinct input. Each store keeps the facts of its recent results and releases them all when it is cleared.
 */
export function wrapCacheStores(
  cacheStores: unknown,
  projectRoot: string,
  runExternalCode?: boolean,
  /** View the inputs are observed in; the host's own when omitted. */
  filesystem?: TtscTransformFilesystemOperations,
  /** Environment recorded reads are compared with; this process's by default. */
  environment?: NodeJS.ProcessEnv,
): unknown {
  const base = resolveFingerprintBase(projectRoot);
  const validator = new TransformEvidenceValidator(
    base,
    runExternalCode,
    filesystem,
    environment,
  );
  const wrap = (store: unknown) =>
    wrapStore(
      store as MetroCacheStore,
      base,
      runExternalCode,
      validator,
      filesystem,
      environment,
    );
  if (Array.isArray(cacheStores)) {
    return cacheStores.map(wrap);
  }
  if (typeof cacheStores === "function") {
    return (metroCache: unknown) => {
      const stores = (cacheStores as (input: unknown) => unknown)(metroCache);
      return Array.isArray(stores) ? stores.map(wrap) : stores;
    };
  }
  if (cacheStores === undefined) {
    return (metroCache: unknown) => {
      const FileStore =
        typeof metroCache === "object" && metroCache !== null
          ? (metroCache as { FileStore?: unknown }).FileStore
          : undefined;
      if (typeof FileStore !== "function") return [];
      const store = new (FileStore as new (options: {
        root: string;
      }) => MetroCacheStore)({
        root: path.join(os.tmpdir(), "metro-cache"),
      });
      return [wrap(store)];
    };
  }
  return cacheStores;
}
