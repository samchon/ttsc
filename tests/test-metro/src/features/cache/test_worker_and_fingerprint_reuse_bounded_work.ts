import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTransformWorker } from "../../../../../packages/metro/src/core/TransformWorker";
import {
  computeProjectFingerprint,
  prepareSnapshot,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import {
  ENV_KEY,
  serializeOptions,
} from "../../../../../packages/metro/src/core/options";
import { ORIGINAL_WORKER_TRANSFORMER_KEY } from "../../../../../packages/metro/src/core/transformEvidence";
import { withTtsc } from "../../../../../packages/metro/src/index";
import { transform as workerTransform } from "../../../../../packages/metro/src/worker";

/**
 * Verifies Metro worker caching and fingerprint discovery avoid repeated work.
 *
 * 1. `createTransformWorker().upstream()` returns the same resolved upstream
 *    transformer object across repeated calls on one worker.
 * 2. `resolveProjectView({ captureDiscoveryEvidence: false })` keeps the exact
 *    discovery candidate file list without capturing per-candidate evidence
 *    baselines that `fingerprintProjectViews` discards.
 * 3. `worker.transform` resolves a project-local bare worker specifier and reuses
 *    it cleanly across repeated calls for the same project root.
 * 4. Re-wrapping a `withTtsc` config preserves both worker and babel transformer
 *    paths without recursing.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `createTransformWorker`, `resolveProjectView`, `computeProjectFingerprint`, `worker.transform`, and `withTtsc` directly.
 * @evidence contracts/testing.md#independent-expectations Verifies exact reference identity, absence of discarded evidence objects, exact call counts, and preserved wrapped config paths.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts `captureDiscoveryEvidence: false` versus default `true`, and first versus repeated worker resolutions and config wraps.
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
        "tsconfig.json": '{"include":["src"]}',
        "src/app.ts": "export const value = 1;\n",
      });
      const full = resolveProjectView({ projectRoot: root });
      const light = resolveProjectView({
        projectRoot: root,
        captureDiscoveryEvidence: false,
      });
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

  ledger.throwIfFailed("metro worker and fingerprint work-reuse checks");
}
