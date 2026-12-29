import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { TtscPrecompilation } from "../../../../../packages/unplugin/src/core/transform/TtscPrecompilation";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";
import { compilerEnvironmentIdentity } from "../../../../../packages/unplugin/src/core/transform/tsconfig/compilerEnvironmentIdentity";
import { stableStringify } from "../../../../../packages/unplugin/src/core/transform/utils/stableStringify";
import { readProjectSelectionEntry } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectSelectionEntry";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { runTurbopackLoader } from "../../../../../packages/unplugin/src/core/turbopack/runTurbopackLoader";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies Cycle 2 performance and filesystem-boundary invariants across
 * project selection, precompilation scheduling, cache-key encoding, Turbopack
 * frozen-options memoization, and `createInputObserver` filesystem injection.
 *
 * 1. `readProjectSelectionEntry` returns identical policy and references across
 *    cold, warming, and warm calls, invalidating immediately on config edits.
 * 2. `TtscPrecompilation.start` skips `JSON.stringify` when `(cwd, options,
 *    aliasPaths, epoch)` are reference-identical while preserving
 *    value-equality deduplication when a fresh object carries equal fields.
 * 3. `createTransformCacheKey` produces byte-for-byte identical output to the
 *    `stableStringify` manifest baseline.
 * 4. `runTurbopackLoader` caches multiple alternating frozen option objects in its
 *    per-worker `WeakMap` instead of thrashing on every call.
 * 5. `createInputObserver` honors injected `operations.filesystem` for scope
 *    location identity checks, including mid-check TOCTOU identity drift.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `readProjectSelectionEntry`, `TtscPrecompilation.start`, `createTransformCacheKey`, `runTurbopackLoader`, and `createInputObserver` directly over temporary projects.
 * @evidence contracts/testing.md#independent-expectations Compares cache keys byte-for-byte against `stableStringify`, counts getter reads for O(1) memoization without patching built-ins, and verifies TOCTOU scope fallback via an injected filesystem view.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts cold vs warm vs edited configs, reference-identical vs cloned precompilation inputs, alternating frozen loader options, and stable vs drifting directory identities.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over `TestProject` temporary directories; starts no compiler, watcher, or bundler host.
 */
export async function test_selection_precompilation_cache_key_and_observer_work_bounds(): Promise<void> {
  const ledger = new TestFailureLedger();

  ledger.row(
    "readProjectSelectionEntry preserves policy and invalidates on extends edits",
    () => {
      const root = TestProject.createProject({
        "base.json": '{"include":["src"]}\n',
        "tsconfig.json":
          '{"extends":"./base.json","references":[{"path":"./pkg"}]}\n',
        "pkg/tsconfig.json": '{"include":["index.ts"]}\n',
        "src/main.ts": "export const a = 1;\n",
      });
      const tsconfig = path.join(root, "tsconfig.json");
      const cold = readProjectSelectionEntry(tsconfig);
      const warm = readProjectSelectionEntry(tsconfig);
      const hit = readProjectSelectionEntry(tsconfig);
      assert.strictEqual(
        hit,
        warm,
        "third read must reuse proven selection entry",
      );
      assert.deepEqual(warm.policy, cold.policy);
      assert.deepEqual(warm.references, cold.references);

      fs.writeFileSync(
        path.join(root, "base.json"),
        '{"include":["src","extra"]}\n',
        "utf8",
      );
      const updated = readProjectSelectionEntry(tsconfig);
      assert.notStrictEqual(updated, hit);
      assert.equal(updated.policy.rootFileSpecs?.include.length, 2);
      assert.ok(
        updated.policy.rootFileSpecs?.include.some((entry) =>
          entry.endsWith("/extra"),
        ),
      );
    },
  );

  ledger.row(
    "TtscPrecompilation.start avoids JSON.stringify on reference-identical sibling deliveries",
    () => {
      const root = TestProject.createProject({
        "src/a.ts": "export const a = 1;\n",
      });
      const cache = createTtscTransformCache();
      try {
        beginTtscTransformBuild(cache);
        let serializedReads = 0;
        const base = resolveOptions({ precompile: ["src/a.ts"] });
        const trackedOptions = Object.defineProperty(
          { ...base },
          "compilerOptions",
          {
            enumerable: true,
            get() {
              serializedReads += 1;
              return base.compilerOptions;
            },
          },
        );
        const aliases = { "@": [path.join(root, "src")] };
        let starts = 0;
        const capture = async () => {
          starts += 1;
        };
        for (let i = 0; i < 20; i++) {
          TtscPrecompilation.start(
            cache,
            trackedOptions,
            aliases,
            capture,
            () => root,
          );
        }
        assert.equal(starts, 1, "entry must start once per pass");
        assert.equal(
          serializedReads,
          1,
          "reference-identical calls must serialize options only once (O(1))",
        );

        // Equal-value fresh aliasPaths object still deduplicates without restarting.
        TtscPrecompilation.start(
          cache,
          trackedOptions,
          { "@": [path.join(root, "src")] },
          capture,
          () => root,
        );
        assert.equal(starts, 1, "equal-value context must not restart");
        assert.equal(serializedReads, 2);

        // Advancing epoch starts again.
        beginTtscTransformBuild(cache);
        TtscPrecompilation.start(
          cache,
          trackedOptions,
          aliases,
          capture,
          () => root,
        );
        assert.equal(
          starts,
          2,
          "new build epoch must schedule precompilation again",
        );
      } finally {
        resetTtscTransformCache(cache);
      }
    },
  );

  ledger.row(
    "createTransformCacheKey matches stableStringify byte-for-byte",
    () => {
      const root = TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}\n',
      });
      const tsconfig = path.join(root, "tsconfig.json");
      const identities = createHostPathIdentityContext();
      const aliasPaths = { "@": [path.join(root, "src")] };
      const compilerOptions = { target: "ES2022", strict: true };
      const compilerEnvironment = { NODE_ENV: "development" };
      for (const plugins of [undefined, [{ transform: "demo" }]] as const) {
        const actual = createTransformCacheKey({
          aliasPaths,
          compilerEnvironment,
          compilerOptions,
          identities,
          plugins: plugins as unknown as Parameters<
            typeof createTransformCacheKey
          >[0]["plugins"],
          projectRoot: root,
          tsconfig,
        });
        const expected = stableStringify({
          aliasPaths: JSON.stringify(aliasPaths),
          compilerOptions: JSON.stringify(compilerOptions),
          compilerEnvironment: compilerEnvironmentIdentity(compilerEnvironment),
          plugins: JSON.stringify(plugins),
          projectRoot: pathIdentityKey(root, identities),
          tsconfig: pathIdentityKey(tsconfig, identities),
        });
        assert.equal(actual, expected);
      }
    },
  );

  await ledger.rowAsync(
    "runTurbopackLoader memoizes alternating frozen option objects without thrashing",
    async () => {
      const root = TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}\n',
        "src/a.ts": "export const a = 1;\n",
      });
      const file = path.join(root, "src", "a.ts");
      const cache = createTtscTransformCache();
      const watchState = createTurbopackWatchState({
        openBridge: () => ({
          begin: () => 1,
          changed: () => undefined,
          close: async () => undefined,
          compiled: () => undefined,
          owes: () => false,
          register: () => undefined,
        }),
        refreshRecords: () => undefined,
      });
      try {
        let readsA = 0;
        let readsB = 0;
        const makeFrozen = (onRead: () => void, project: string) =>
          Object.freeze(
            Object.defineProperties(
              {},
              {
                plugins: { enumerable: true, value: [] },
                project: {
                  enumerable: true,
                  get() {
                    onRead();
                    return project;
                  },
                },
              },
            ),
          );
        const optA = makeFrozen(
          () => {
            readsA += 1;
          },
          path.join(root, "tsconfig.json"),
        );
        const optB = makeFrozen(
          () => {
            readsB += 1;
          },
          path.join(root, "tsconfig.json"),
        );

        const deliver = (opts: object) =>
          new Promise<void>((resolve, reject) => {
            runTurbopackLoader(
              {
                async: () => (error) => (error ? reject(error) : resolve()),
                getOptions: () => opts,
                resourcePath: file,
                rootContext: root,
              },
              "export const a = 1;\n",
              {
                cache,
                watchState,
                environment: { NODE_ENV: "production" },
                cwd: () => root,
              },
            );
          });
        for (let i = 0; i < 6; i++) {
          await deliver(optA);
          await deliver(optB);
        }
        assert.equal(
          readsA,
          1,
          "first frozen option object must resolve once across alternating deliveries",
        );
        assert.equal(
          readsB,
          1,
          "second frozen option object must resolve once across alternating deliveries",
        );
      } finally {
        resetTtscTransformCache(cache);
      }
    },
  );

  ledger.row(
    "createInputObserver uses injected operations.filesystem for scope identity and handles TOCTOU drift",
    () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "project/src/main.ts": "export const a = 1;\n",
          "external/a.ts": "export const extA = 1;\n",
          "external/sub/b.ts": "export const extB = 2;\n",
        }),
      );
      const projectRoot = path.join(root, "project");
      const externalDir = path.join(root, "external");
      const externalSubDir = path.join(externalDir, "sub");
      const extA = path.join(externalDir, "a.ts");
      const extB = path.join(externalSubDir, "b.ts");
      let inOwnerB = false;
      let ownerBStatCalls = 0;
      let driftedAfterRealpath = false;
      let closedExternal = 0;
      let openedExternalSub = 0;
      const observer = createInputObserver(() => undefined, {
        filesystem: {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          statBigInt: (location) => {
            const stat = DEFAULT_FILESYSTEM_OPERATIONS.statBigInt(location);
            if (
              inOwnerB &&
              path.resolve(location) === path.resolve(externalDir)
            ) {
              ownerBStatCalls += 1;
              // Call 1 in owner-b: replace() entry scopeLocationHolds check (matches).
              // Call 2 in owner-b: ensureScope() pre-realpath check (matches).
              // Call 3 in owner-b: ensureScope() post-realpath TOCTOU check (drifts -> failScope + continue).
              if (ownerBStatCalls === 3) {
                driftedAfterRealpath = true;
                return Object.assign(
                  Object.create(Object.getPrototypeOf(stat)),
                  stat,
                  { ino: stat.ino + 999n },
                );
              }
            }
            return stat;
          },
        },
        watch: (scope) => {
          if (path.resolve(scope) === path.resolve(externalSubDir)) {
            openedExternalSub += 1;
          }
          return {
            close: () => {
              if (path.resolve(scope) === path.resolve(externalDir)) {
                closedExternal += 1;
              }
            },
          };
        },
      });
      try {
        observer.open(projectRoot, false);
        observer.replace("owner-a", [{ file: extA }], false, observer.begin());
        inOwnerB = true;
        observer.replace("owner-b", [{ file: extB }], false, observer.begin());
        assert.equal(
          ownerBStatCalls,
          3,
          "replace must validate scope at entry (1), pre-realpath (2), and post-realpath TOCTOU (3)",
        );
        assert.equal(
          driftedAfterRealpath,
          true,
          "ensureScope must recheck candidate identity after realpath",
        );
        assert.equal(
          closedExternal,
          1,
          "TOCTOU identity drift after realpath must fail and close the drifted scope",
        );
        assert.equal(
          openedExternalSub,
          1,
          "post-realpath TOCTOU failure must open a dedicated scope for external/sub",
        );
      } finally {
        observer.dispose();
      }
    },
  );

  ledger.throwIfFailed("Cycle 2 performance and filesystem-boundary checks");
}
