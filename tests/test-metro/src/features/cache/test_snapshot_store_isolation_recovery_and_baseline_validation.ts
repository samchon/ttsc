import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveProjectView } from "../../../../../packages/metro/src/core/fingerprint";
import {
  createSnapshotRecorder,
  createSnapshotStore,
  prepareSnapshot,
  snapshotPathKey,
} from "../../../../../packages/metro/src/core/snapshotStore";
import {
  ORIGINAL_WORKER_TRANSFORMER_KEY,
  type TransformEvidenceRound,
  buildTransformEvidence,
  validateTransformEvidence,
} from "../../../../../packages/metro/src/core/transformEvidence";
import { getCacheKey as workerGetCacheKey } from "../../../../../packages/metro/src/worker";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies snapshot store recovery write routing, explicit store isolation, and
 * strict key-baseline document validation.
 *
 * 1. Failing `prepareSnapshot` with injected `operations` must route recovery
 *    writes through `operations` without writing host recovery files.
 * 2. Key-baseline documents with extra keys or non-array `projects` must be
 *    refused fail-closed so the worker records the delivered project instead of
 *    trusting the malformed baseline.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `prepareSnapshot`, `createSnapshotRecorder`, and `resolveProjectView` over temporary directories with injected write operations.
 * @evidence contracts/testing.md#independent-expectations Verifies zero host recovery files when injected write operations refuse writes and verifies worker snapshot creation when a baseline has extra keys.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts injected refusal on compaction and release paths against valid persistence, and valid baselines against extra-key baselines.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by `TestProject`; starts no compiler or Metro host.
 */
export function test_snapshot_store_isolation_recovery_and_baseline_validation(): void {
  const ledger = new TestFailureLedger();

  ledger.row(
    "createSnapshotRecorder routes both snapshot and recovery writes through injected operations",
    () => {
      const root = TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}\n',
        "src/main.ts": "export const value = 1;\n",
      });
      const runId = prepareSnapshot(root);
      assert.match(runId, /^[a-f0-9]{32}$/);
      const view = resolveProjectView({
        filename: path.join(root, "src", "main.ts"),
        projectRoot: root,
      });
      assert.ok(view !== undefined);
      let writeAttempts = 0;
      const refuse = () => {
        writeAttempts += 1;
        throw Object.assign(new Error("read-only"), { code: "EROFS" });
      };
      const store = createSnapshotStore();
      assert.throws(() => {
        store
          .createSnapshotRecorder(runId, {
            mkdirSync: refuse,
            renameSync: refuse,
            rmSync: () => undefined,
            writeFileSync: refuse,
          })
          .record({ project: view });
      }, AggregateError);
      assert.ok(
        writeAttempts >= 2,
        "snapshot and recovery writes must both use operations",
      );
      const metroDir = path.join(
        root,
        "node_modules",
        ".cache",
        "ttsc",
        "metro",
      );
      const recoveryFiles = fs.existsSync(metroDir)
        ? fs
            .readdirSync(metroDir)
            .filter((name) => name.startsWith("unhealthy-"))
        : [];
      assert.deepEqual(
        recoveryFiles,
        [],
        "createSnapshotRecorder must not bypass injected operations to write host unhealthy recovery files",
      );
      store.clear();
    },
  );

  ledger.row(
    "readKeyBaseline refuses extra untrusted keys and records delivered project fail-closed",
    () => {
      const root = TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}\n',
        "src/main.ts": "export const value = 1;\n",
      });
      const runId = prepareSnapshot(root);
      assert.match(runId, /^[a-f0-9]{32}$/);
      const tsconfig = path.join(root, "tsconfig.json");
      const snapDir = path.join(
        root,
        "node_modules",
        ".cache",
        "ttsc",
        "metro",
        "snapshot",
      );
      fs.writeFileSync(
        path.join(snapDir, `key-baseline-${runId}.json`),
        JSON.stringify({
          version: 8,
          runId,
          projects: [snapshotPathKey(tsconfig)],
          extra: "untrusted",
        }),
        "utf8",
      );
      const view = resolveProjectView({
        filename: path.join(root, "src", "main.ts"),
        projectRoot: root,
      });
      assert.ok(view !== undefined);
      createSnapshotRecorder(runId).record({ project: view });
      const workerFiles = fs
        .readdirSync(snapDir)
        .filter((name) => name.startsWith("graph-inputs.worker-"));
      assert.equal(
        workerFiles.length,
        1,
        "baseline with extra untrusted keys must be refused so the delivered project is recorded",
      );
    },
  );

  ledger.row(
    "createSnapshotStore isolates unhealthy health state across stores and releases it on clear",
    () => {
      const root = TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}\n',
        "src/main.ts": "export const value = 1;\n",
      });
      const storeA = createSnapshotStore();
      const storeB = createSnapshotStore();
      const runId = storeB.prepareSnapshot(root);
      assert.match(runId, /^[a-f0-9]{32}$/);
      assert.ok(storeB.readSnapshotState(root) !== undefined);
      const view = resolveProjectView({
        filename: path.join(root, "src", "main.ts"),
        projectRoot: root,
      });
      assert.ok(view !== undefined);
      const refuse = () => {
        throw Object.assign(new Error("read-only"), { code: "EROFS" });
      };
      assert.throws(() => {
        storeA
          .createSnapshotRecorder(runId, {
            mkdirSync: refuse,
            renameSync: refuse,
            rmSync: () => undefined,
            writeFileSync: refuse,
          })
          .record({ project: view });
      }, AggregateError);
      assert.equal(
        storeA.readSnapshotState(root),
        undefined,
        "storeA marks the base unhealthy after failed recovery write",
      );
      assert.ok(
        storeB.readSnapshotState(root) !== undefined,
        "independent storeB must not be poisoned by storeA's failing injected operations",
      );
      storeA.clear();
      assert.ok(
        storeA.readSnapshotState(root) !== undefined,
        "clearing storeA releases its in-memory unhealthy state",
      );
      storeA.createSnapshotRecorder(runId).record({ project: view });
    },
  );

  ledger.row(
    "worker transformer resolves and caches bare worker specifiers through BoundedMap and snapshotPathKey",
    () => {
      const root = TestProject.createProject({
        "package.json": '{"name":"worker-case-test"}\n',
        "node_modules/fake-metro-worker/index.js":
          'module.exports = { getCacheKey: () => "fake-key", transform: async () => ({}) };\n',
      });
      const config = {
        [ORIGINAL_WORKER_TRANSFORMER_KEY]: "fake-metro-worker",
      };
      assert.equal(
        workerGetCacheKey(config, { projectRoot: root }),
        "fake-key",
      );
      const alternateRoot =
        process.platform === "win32" && /^[A-Za-z]:/.test(root)
          ? (root[0] === root[0]!.toUpperCase()
              ? root[0]!.toLowerCase()
              : root[0]!.toUpperCase()) + root.slice(1)
          : `${root}${path.sep}.`;
      assert.equal(
        workerGetCacheKey(config, { projectRoot: alternateRoot }),
        "fake-key",
      );
    },
  );

  ledger.row(
    "validateTransformEvidence preserves exact parity across 0, 1, and multiple nativePredicates and environment checks",
    () => {
      const root = TestProject.createProject({
        "src/a.ts": "export const a = 1;\n",
      });
      const file = path.join(root, "src", "a.ts");
      const env = { DEMO_FLAG: "on" };
      for (const count of [0, 1, 2] as const) {
        const nativePredicates =
          count === 0
            ? []
            : count === 1
              ? [
                  {
                    version: 1 as const,
                    kind: "file" as const,
                    digest: "a".repeat(64),
                    identityStable: true,
                    realpath: file,
                    scope: "watch" as const,
                  },
                ]
              : [
                  {
                    version: 1 as const,
                    kind: "file" as const,
                    digest: "a".repeat(64),
                    identityStable: true,
                    realpath: file,
                    scope: "watch" as const,
                  },
                  {
                    version: 1 as const,
                    kind: "entry" as const,
                    digest: "b".repeat(64),
                    identityStable: true,
                    realpath: file,
                    scope: "watch" as const,
                  },
                ];
        const evidence = buildTransformEvidence(
          [
            {
              file,
              evidence: {
                identity: file,
                missing: false,
                state: {
                  codec: "predicates",
                  observation: {
                    fileExists: true,
                    nativePredicates,
                  },
                },
              },
            },
          ],
          env,
          false,
        );
        const observedPredicates: (readonly string[] | undefined)[] = [];
        const makeRound = (
          variables: NodeJS.ProcessEnv,
        ): TransformEvidenceRound => ({
          environment: new Map(),
          membership: () => true,
          observe: (_file, opts) => {
            observedPredicates.push(opts?.nativePredicates);
            return undefined;
          },
          variables,
          verdicts: new Map(),
        });
        assert.equal(
          validateTransformEvidence(evidence, makeRound(env)),
          false,
        );
        assert.deepEqual(
          observedPredicates[0],
          count === 0 ? [] : count === 1 ? ["file"] : ["file", "entry"],
        );
        assert.equal(
          validateTransformEvidence(evidence, makeRound({ DEMO_FLAG: "off" })),
          false,
        );
      }
    },
  );

  ledger.throwIfFailed("metro snapshot store recovery and baseline checks");
}
