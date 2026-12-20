import os from "node:os";
import path from "node:path";

import { resolveFingerprintBase } from "./fingerprint";
import {
  WORKER_TRANSFORM_EVIDENCE_KEY,
  createTransformEvidenceMemo,
  validateTransformEvidence,
} from "./transformEvidence";

interface CacheStoreLike {
  name?: string;
  get: (key: Buffer) => unknown | Promise<unknown>;
  set: (key: Buffer, value: unknown) => void | Promise<void>;
  clear?: () => void | Promise<void>;
}

// Reapplying withTtsc can change the project or permission. Keep one
// validator over the raw store even across copies of the adapter (#2185).
const wrapper = Symbol.for("@ttsc/metro/cache-store/v1");

interface StoreBinding {
  store: CacheStoreLike;
  base: string;
  runExternalCode: boolean | undefined;
}

function wrapStore(
  candidate: CacheStoreLike & { [wrapper]?: StoreBinding },
  base: string,
  runExternalCode: boolean | undefined,
): CacheStoreLike {
  const prior = candidate[wrapper];
  if (prior?.base === base && prior.runExternalCode === runExternalCode)
    return candidate;
  const store = prior?.store ?? candidate;
  const wrapped: CacheStoreLike = {
    ...(typeof store.name === "string" ? { name: store.name } : {}),
    async get(key: Buffer) {
      const value = await store.get(key);
      if (value === null || value === undefined) return value;
      if (typeof value !== "object" || value === null) return null;
      const evidence = (value as Record<string, unknown>)[
        WORKER_TRANSFORM_EVIDENCE_KEY
      ];
      return validateTransformEvidence(
        evidence,
        base,
        createTransformEvidenceMemo(),
        runExternalCode,
      )
        ? value
        : null;
    },
    async set(key: Buffer, value: unknown) {
      if (typeof value === "object" && value !== null) {
        const evidence = (value as Record<string, unknown>)[
          WORKER_TRANSFORM_EVIDENCE_KEY
        ];
        if (
          typeof evidence === "object" &&
          evidence !== null &&
          "volatile" in evidence
        ) {
          return;
        }
      }
      await store.set(key, value);
    },
    clear() {
      return store.clear?.();
    },
  };
  Object.defineProperty(wrapped, wrapper, {
    value: { store, base, runExternalCode },
  });
  return wrapped;
}

/**
 * Wrap Metro cache stores so results without current module evidence miss.
 *
 * Supports Metro's array, factory-function and omitted default cache-store
 * shapes. Each wrapped store validates the per-module evidence attached by the
 * worker transformer before returning a cached result and refuses to persist
 * results whose transform declared volatile output.
 *
 * @evidence contracts/common.md#principled-implementation Wraps the supplied stores or Metro's default FileStore factory and validates each stored result's evidence before a hit; volatile results are not written.
 * @evidence contracts/common.md#clear-and-simple-design One owner normalizes array/function/omitted cache-store shapes and shares one validation wrapper per store.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed, missing or stale evidence returns a cache miss instead of trusting project-wide key membership; wrapping twice preserves one wrapper.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains supported store shapes, evidence validation and volatile refusal.
 * @evidence contracts/portability.md#os-neutral-implementation Node path and os temp directory supply Metro's default store root; validation delegates native path/environment handling to its owners.
 * @evidence contracts/performance.md#efficient-algorithms Each cache get validates recorded input facts once per read-owned memo; cache set adds one volatile flag check.
 * @evidence contracts/performance.md#reuse-equivalent-work A cached transform result is reused exactly when its recorded module evidence still matches current inputs and environment.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The wrapper retains no baselines between reads and only delegates stored output devices to the underlying store.
 */
export function wrapCacheStores(
  cacheStores: unknown,
  projectRoot: string,
  runExternalCode?: boolean,
): unknown {
  const base = resolveFingerprintBase(projectRoot);
  const wrap = (store: unknown) =>
    wrapStore(store as CacheStoreLike, base, runExternalCode);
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
      }) => CacheStoreLike)({
        root: path.join(os.tmpdir(), "metro-cache"),
      });
      return [wrap(store)];
    };
  }
  return cacheStores;
}
