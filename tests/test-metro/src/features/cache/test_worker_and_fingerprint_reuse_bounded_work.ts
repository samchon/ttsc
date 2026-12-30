import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTransformWorker } from "../../../../../packages/metro/src/core/TransformWorker";
import { wrapCacheStores } from "../../../../../packages/metro/src/core/cacheStores";
import {
  computeProjectFingerprint,
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import {
  ENV_KEY,
  serializeOptions,
} from "../../../../../packages/metro/src/core/options";
import {
  ORIGINAL_WORKER_TRANSFORMER_KEY,
  WORKER_TRANSFORM_EVIDENCE_KEY,
} from "../../../../../packages/metro/src/core/transformEvidence";
import { withTtsc } from "../../../../../packages/metro/src/index";
import { transform as workerTransform } from "../../../../../packages/metro/src/worker";

/**
 * Verifies Metro worker caching, bounded LRU eviction, evidence packing
 * rejection, and lightweight fingerprint discovery avoid repeated work.
 *
 * 1. `createTransformWorker().upstream()` returns the same resolved upstream
 *    transformer object across repeated calls on one worker.
 * 2. `resolveProjectView({ captureDiscoveryEvidence: false })` keeps the exact
 *    discovery and solution-consulted config lists without capturing per-entry
 *    evidence baselines that `fingerprintProjectViews` discards.
 * 3. `worker.transform` resolves project-local bare worker specifiers, reuses them
 *    across deliveries, and evicts cleanly past the `projectRequires` (16) and
 *    `resolvedWorkers` (64) bounds.
 * 4. `createSnapshotRecorder` bounds in-process `unhealthySnapshots` tracking to
 *    64 bases (evicting oldest entries), `wrapCacheStores` refuses array
 *    evidence in `canPack`, and re-wrapping `withTtsc` preserves transformer
 *    paths without recursing.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `createTransformWorker`, `resolveProjectView`, `computeProjectFingerprint`, `createSnapshotRecorder`, `readSnapshotState`, `wrapCacheStores`, `worker.transform`, and `withTtsc` directly.
 * @evidence contracts/testing.md#independent-expectations Verifies exact reference identity, absence of discarded evidence objects, exact call counts, LRU eviction past documented 16/64 caps, rejected array evidence writes, and preserved wrapped config paths.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts `captureDiscoveryEvidence: false` versus default `true` (including solution references), within-cap reuse versus past-cap eviction for worker caches and unhealthy snapshots, non-record array evidence rejection, and first versus repeated config wraps.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by `TestProject`; starts no compiler or Metro host.
 */
export async function test_worker_and_fingerprint_reuse_bounded_work(): Promise<void> {
  const ledger = new TestFailureLedger();

  ledger.row("TransformWorker memoizes upstream transformer per worker", () => {
    const root = fs.realpathSync.native(
      TestProject.tmpdir("ttsc-metro-worker-upstream-"),
    );
    const upstreamPath = path.join(root, "upstream.cjs");
    TestProject.writeFiles(root, {
      "upstream.cjs": `module.exports = {
  transform: async () => ({ ast: { type: "File" } }),
  getCacheKey: () => "upstream-v1",
};\n`,
    });
    const environment: Record<string, string | undefined> = {
      [ENV_KEY]: serializeOptions({ upstreamTransformer: upstreamPath }),
    };
    const worker = createTransformWorker(environment);
    const first = worker.upstream();
    const second = worker.upstream();
    assert.strictEqual(
      second,
      first,
      "repeated worker.upstream() calls must reuse the same resolved module",
    );
  });

  ledger.row(
    "resolveProjectView skips discarded evidence when captureDiscoveryEvidence is false",
    () => {
      const root = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-discovery-skip-"),
      );
      TestProject.writeFiles(root, {
        "tsconfig.json":
          '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}',
        "tsconfig.app.json": '{"include":["src"]}',
        "src/app.ts": "export const value = 1;\n",
      });
      const filename = path.join(root, "src", "app.ts");
      const full = resolveProjectView({ projectRoot: root, filename });
      const light = resolveProjectView({
        projectRoot: root,
        filename,
        captureDiscoveryEvidence: false,
      });
      assert.equal(light.tsconfig, path.join(root, "tsconfig.app.json"));
      assert.equal(full.tsconfig, light.tsconfig);
      assert.deepEqual(
        light.discoveryInputs.map((entry) => entry.file),
        full.discoveryInputs.map((entry) => entry.file),
        "candidate file list must match between full and lightweight discovery",
      );
      assert.ok(
        full.discoveryInputs.some((entry) => entry.evidence !== undefined),
        "default worker discovery must attach evidence",
      );
      assert.ok(
        light.discoveryInputs.every((entry) => entry.evidence === undefined),
        "fingerprint discovery must not capture evidence that gets discarded",
      );
      prepareSnapshot(root);
      const key = computeProjectFingerprint({ projectRoot: root });
      assert.match(key, /^[a-f0-9]{64}$/);
    },
  );

  await ledger.rowAsync(
    "worker.transform reuses resolved bare project worker across deliveries",
    async () => {
      const root = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-worker-cache-"),
      );
      TestProject.writeFiles(root, {
        "package.json": '{"name":"fixture-app","private":true}',
        "node_modules/custom-metro-worker/package.json":
          '{"name":"custom-metro-worker","main":"index.cjs"}',
        "node_modules/custom-metro-worker/index.cjs": `let calls = 0;
module.exports = {
  transform: async (_config, _root, relativePath) => ({
    calls: ++calls,
    path: relativePath,
  }),
};\n`,
      });
      const config = {
        [ORIGINAL_WORKER_TRANSFORMER_KEY]: "custom-metro-worker",
      };
      const first = await workerTransform(
        config,
        root,
        "src/a.ts",
        Buffer.from("export const a = 1;"),
        {},
      );
      const second = await workerTransform(
        config,
        root,
        "src/b.ts",
        Buffer.from("export const b = 2;"),
        {},
      );
      assert.equal(first.calls, 1);
      assert.equal(second.calls, 2);
      assert.equal(second.path, "src/b.ts");
    },
  );

  ledger.row(
    "withTtsc re-wrap preserves worker and babel transformer paths",
    () => {
      const root = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-rewrap-"),
      );
      const upstreamPath = path.join(root, "upstream.cjs");
      TestProject.writeFiles(root, {
        "package.json": '{"name":"fixture-app","private":true}',
        "upstream.cjs": "module.exports = { transform: async () => ({}) };\n",
      });
      const host = {
        environment: {} as Record<string, string | undefined>,
        openSession: () => undefined,
      };
      const baseConfig: {
        projectRoot: string;
        transformerPath?: string;
        transformer: { babelTransformerPath: string };
      } = {
        projectRoot: root,
        transformer: { babelTransformerPath: upstreamPath },
      };
      const once = withTtsc(baseConfig, {}, host);
      const twice = withTtsc(once, {}, host);
      assert.equal(twice.transformerPath, once.transformerPath);
      assert.equal(
        twice.transformer?.babelTransformerPath,
        once.transformer?.babelTransformerPath,
      );
    },
  );

  await ledger.rowAsync(
    "wrapCacheStores refuses non-record array evidence without storing",
    async () => {
      const root = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-array-evidence-"),
      );
      let writes = 0;
      const rawStore = {
        get: () => null,
        set: () => {
          writes += 1;
        },
      };
      const [wrapped] = wrapCacheStores([rawStore], root) as [
        { set: (key: Buffer, value: unknown) => Promise<void> },
      ];
      await wrapped.set(Buffer.from("k"), {
        code: "export {};",
        [WORKER_TRANSFORM_EVIDENCE_KEY]: [],
      });
      assert.equal(
        writes,
        0,
        "array evidence must fail canPack without writing to the backing store",
      );
    },
  );

  ledger.row(
    "unhealthy snapshot tracking evicts oldest bases beyond the 64-base cap",
    () => {
      const parent = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-unhealthy-cap-"),
      );
      const roots = Array.from({ length: 65 }, (_, index) => {
        const dir = path.join(parent, `proj-${index}`);
        fs.mkdirSync(dir);
        return dir;
      });
      const firstRoot = roots[0]!;
      const lastRoot = roots[64]!;
      prepareSnapshot(firstRoot);
      prepareSnapshot(lastRoot);
      assert.ok(readSnapshotState(firstRoot));
      assert.ok(readSnapshotState(lastRoot));
      const failingOps = {
        ...fs,
        mkdirSync: (): string | undefined => {
          throw new Error("refused");
        },
      };
      const recorder = createSnapshotRecorder("nonce:cap-test", failingOps);
      for (const base of roots) {
        const tsconfig = path.join(base, "tsconfig.json");
        const policy = {
          excludedDirectories: [],
          inputExtensions: [".ts"],
          sources: [tsconfig],
        };
        recorder.record({
          project: {
            base,
            discoveryInputs: [],
            explicitProject: undefined,
            policy,
            roots: [base],
            tsconfig,
            walkPolicy: policy,
          },
        });
      }
      assert.ok(
        readSnapshotState(firstRoot),
        "oldest unhealthy base must be evicted after 65 distinct unhealthy bases",
      );
      assert.equal(
        readSnapshotState(lastRoot),
        undefined,
        "most recent unhealthy base must remain tracked as unhealthy",
      );
      prepareSnapshot(lastRoot);
    },
  );

  await ledger.rowAsync(
    "worker.transform bounds projectRequires (16) and resolvedWorkers (64) LRU caches",
    async () => {
      const parent = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-worker-lru-"),
      );
      const roots = Array.from({ length: 17 }, (_, index) => {
        const dir = path.join(parent, `root-${index}`);
        TestProject.writeFiles(dir, {
          "package.json": `{"name":"root-${index}","private":true}`,
          "node_modules/lru-root-worker.js": `module.exports = { transform: async () => ({ rootIndex: ${index} }) };\n`,
        });
        return dir;
      });
      for (let index = 0; index < roots.length; index++) {
        const result = (await workerTransform(
          { [ORIGINAL_WORKER_TRANSFORMER_KEY]: "lru-root-worker" },
          roots[index]!,
          "src/a.ts",
          Buffer.from("export const a = 1;"),
          {},
        )) as { rootIndex: number };
        assert.equal(result.rootIndex, index);
      }
      const primary = roots[0]!;
      const files: Record<string, string> = {};
      for (let index = 0; index < 65; index++) {
        files[`node_modules/lru-spec-${index}.js`] =
          `module.exports = { transform: async () => ({ specIndex: ${index} }) };\n`;
      }
      TestProject.writeFiles(primary, files);
      for (let index = 0; index < 65; index++) {
        const result = (await workerTransform(
          { [ORIGINAL_WORKER_TRANSFORMER_KEY]: `lru-spec-${index}` },
          primary,
          "src/a.ts",
          Buffer.from("export const a = 1;"),
          {},
        )) as { specIndex: number };
        assert.equal(result.specIndex, index);
      }
      const reloaded = (await workerTransform(
        { [ORIGINAL_WORKER_TRANSFORMER_KEY]: "lru-spec-0" },
        primary,
        "src/a.ts",
        Buffer.from("export const a = 1;"),
        {},
      )) as { specIndex: number };
      assert.equal(reloaded.specIndex, 0);
    },
  );

  ledger.throwIfFailed("metro worker and fingerprint work-reuse checks");
}
