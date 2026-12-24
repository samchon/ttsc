import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { wrapCacheStores } from "../../../../packages/metro/src/core/cacheStores";
import {
  buildTransformEvidence,
  recordTransformEvidence,
} from "../../../../packages/metro/src/core/transformEvidence";
import {
  type TtscWatchInput,
  captureWatchInputBaseline,
} from "../../../../packages/unplugin/src/api";
import { prepareSnapshot } from "./metro-cache";
import { TestMetroRuntime } from "./metro-runtime";

interface MemoryStore {
  name: string;
  get(key: Buffer): unknown | Promise<unknown>;
  set(key: Buffer, value: unknown): void | Promise<void>;
  clear(): void;
}

const ENV_NAME = "TTSC_METRO_EVIDENCE_TEST";

function createMemoryStore(): MemoryStore {
  const entries = new Map<string, string>();
  return {
    name: "memory",
    get(key) {
      const stored = entries.get(key.toString("hex"));
      return stored === undefined ? null : JSON.parse(stored);
    },
    set(key, value) {
      entries.set(key.toString("hex"), JSON.stringify(value));
    },
    clear() {
      entries.clear();
    },
  };
}

function observedInput(file: string): TtscWatchInput {
  const baseline = captureWatchInputBaseline(file, undefined, {});
  assert.ok(baseline, `unstable baseline for ${file}`);
  return {
    file,
    evidence: {
      identity: baseline.identity,
      missing: false,
      state: { codec: "host", hash: baseline.hostHash },
    },
  };
}

function sha1(value: Buffer | string): string {
  return createHash("sha1").update(value).digest("hex");
}

/**
 * Verifies Metro's static key plus per-result evidence reuses unaffected
 * modules across restarts that share one cache store.
 *
 * 1. Run a cold start through the worker wrapper and wrapped cache store, then
 *    restart unchanged and after a worker delivers a new external input; both
 *    perform zero transforms.
 * 2. Edit an unimported module, a shared type, a global declaration, an
 *    environment value, a node_modules type, a sibling type, an unreachable
 *    external path and a reached external path; assert exact transform calls.
 *    Change the shared type between static-key computation and its transform,
 *    then restart unchanged and verify the reused result carries the new
 *    state.
 * 3. Add a root file and edit tsconfig; assert both move the static key and
 *    re-transform every module. Restore the shared type and environment and
 *    verify fresh dependent evidence validates again.
 * 4. Declare one module's output volatile, and assert the next start transforms
 *    that module alone under an unchanged static key.
 *
 * @evidence contracts/testing.md#behavioral-verification Drives production transformer.getCacheKey, worker.transform, wrapCacheStores and recordTransformEvidence through real temporary files, counting every worker-transform call across repeated starts sharing one cache store.
 * @evidence contracts/testing.md#independent-expectations Exact expected transform counts derive from the authored module dependency map and literal source edits rather than from implementation keys or evidence values.
 * @evidence contracts/testing.md#distinguishing-cases Separates unchanged hits, newly delivered external input, unimported edit, shared type edit, global declaration edit, node_modules and sibling type edits, environment change, reached and unreachable external edits, key-to-transform race, root membership addition, config edit, A-B-A restoration and one volatile module among ordinary ones.
 * @evidence contracts/testing.md#execution-ownership One source unit owns its temporary project, sibling directory, cache store and environment in-process, and removes its roots in finally.
 */
export async function assertMetroReusesUnaffectedModulesAcrossRestarts(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-evidence-cache-"),
  );
  const externalRoot = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-evidence-external-"),
  );
  const fixtureRoot = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-evidence-worker-"),
  );
  const environment: NodeJS.ProcessEnv = { [ENV_NAME]: "one" };
  const reachedFile = path.join(externalRoot, "reached.txt");
  const unreachableFile = path.join(externalRoot, "unreachable.txt");
  const siblingType = path.join(externalRoot, "sibling-types.d.ts");
  const nodeModulesType = path.join(
    root,
    "node_modules",
    "@types",
    "evidence",
    "index.d.ts",
  );
  const typeFile = path.join(root, "src", "types.ts");
  const globalType = path.join(root, "src", "global.d.ts");
  const modules = [
    "src/types.ts",
    "src/a.ts",
    "src/b.ts",
    "src/entry.ts",
    "src/unused.ts",
  ];
  const dependencies = new Map<string, readonly string[]>([
    ["src/types.ts", [globalType]],
    ["src/a.ts", [typeFile, globalType, reachedFile, nodeModulesType]],
    ["src/b.ts", [typeFile, globalType]],
    [
      "src/entry.ts",
      [
        path.join(root, "src", "a.ts"),
        path.join(root, "src", "b.ts"),
        typeFile,
        globalType,
        siblingType,
      ],
    ],
    ["src/unused.ts", [globalType]],
  ]);
  let workerTransformCalls: string[] = [];
  let volatileModule: string | undefined;
  try {
    TestProject.writeFiles(root, {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true },
        include: ["src"],
      }),
      "src/types.ts": "export interface Box { value: number }\n",
      "src/a.ts": "export const a = { value: 1 as const };\n",
      "src/b.ts": "export const b = { value: 2 as const };\n",
      "src/entry.ts": "export const total = 3;\n",
      "src/unused.ts": "export const unused = 1;\n",
      "src/global.d.ts":
        "declare global { interface GlobalEvidence { value: number } }\n",
      "node_modules/@types/evidence/index.d.ts":
        "export interface NodeType { value: number }\n",
    });
    TestProject.writeFiles(externalRoot, {
      "reached.txt": "reached v1\n",
      "unreachable.txt": "unreachable v1\n",
      "sibling-types.d.ts": "export interface SiblingType { value: number }\n",
    });
    const store = (
      wrapCacheStores(
        [createMemoryStore()],
        root,
        undefined,
        undefined,
        environment,
      ) as MemoryStore[]
    )[0]!;
    const worker = await TestMetroRuntime.loadWorker();
    const originalWorkerPath = path.join(fixtureRoot, "worker-original.cjs");
    const config = { __ttscMetroOriginalTransformerPath: originalWorkerPath };
    TestMetroRuntime.writeWorker(originalWorkerPath, {
      transform: async (
        _config: unknown,
        _projectRoot: string,
        projectRelativePath: string,
        data: Buffer,
      ) => {
        workerTransformCalls.push(projectRelativePath);
        const dependencyFiles = dependencies.get(projectRelativePath) ?? [];
        const dependencyTexts = Object.fromEntries(
          dependencyFiles.map((file) => [file, fs.readFileSync(file, "utf8")]),
        );
        recordTransformEvidence(
          buildTransformEvidence(
            dependencyFiles.map(observedInput),
            projectRelativePath === "src/b.ts"
              ? { [ENV_NAME]: environment[ENV_NAME] ?? null }
              : undefined,
            projectRelativePath === volatileModule,
          ),
        );
        return {
          dependencies: [],
          output: [
            {
              data: {
                code: `// ${projectRelativePath}\n${data.toString("utf8")}`,
                dependencyTexts,
              },
              type: "js/module",
            },
          ],
        };
      },
    });

    const runStart = async (
      beforeLoop?: () => void,
    ): Promise<{
      calls: string[];
      results: Map<string, any>;
      runId: string;
      staticKey: string;
    }> => {
      const runId = await prepareSnapshot(root);
      const staticKey = await TestMetroRuntime.withTransformerEnv(
        { upstreamTransformer: TestMetroRuntime.fakeUpstreamPathOnDisk() },
        (mod) => mod.getCacheKey({ projectRoot: root }),
        runId,
      );
      beforeLoop?.();
      workerTransformCalls = [];
      const results = new Map<string, any>();
      for (const modulePath of modules) {
        const file = path.join(root, modulePath);
        const content = fs.readFileSync(file);
        const fullKey = createHash("sha1")
          .update(staticKey)
          .update("\0")
          .update(modulePath)
          .update("\0")
          .update(sha1(content))
          .digest();
        let result = await store.get(fullKey);
        if (result === null) {
          result = await worker.transform(
            config,
            root,
            modulePath,
            content,
            {},
            undefined,
          );
          await store.set(fullKey, result);
        }
        results.set(modulePath, result);
      }
      return {
        calls: [...workerTransformCalls],
        results,
        runId,
        staticKey,
      };
    };

    const cold = await runStart();
    assert.deepEqual(
      cold.calls,
      modules,
      "cold start transforms every authored module",
    );
    const unchanged = await runStart();
    assert.equal(unchanged.staticKey, cold.staticKey);
    assert.deepEqual(
      unchanged.calls,
      [],
      "unchanged restart reuses every module with zero worker transforms",
    );

    const { createSnapshotRecorder, resolveProjectView } =
      await TestMetroRuntime.loadFingerprint();
    const recorder = createSnapshotRecorder(unchanged.runId, undefined, {
      evidenceKey: true,
    });
    recorder.recordMany({
      inputs: [observedInput(reachedFile)],
      project: resolveProjectView({ projectRoot: root }),
    });
    const afterRecord = await runStart();
    assert.equal(
      afterRecord.staticKey,
      cold.staticKey,
      "delivering a new external input leaves the static key stable",
    );
    assert.deepEqual(
      afterRecord.calls,
      [],
      "the restart after delivering a new input performs zero transforms",
    );

    // `ttsc clean` removes the snapshots and not Metro's store, so the store
    // still holds every result of the earlier epoch.
    fs.rmSync(path.join(root, "node_modules/.cache/ttsc/metro"), {
      recursive: true,
    });
    const cleaned = await runStart();
    assert.notEqual(cleaned.staticKey, cold.staticKey);
    assert.deepEqual(
      cleaned.calls,
      modules,
      "a start without its snapshot reaches no stored result",
    );
    const settled = await runStart();
    assert.equal(settled.staticKey, cleaned.staticKey);
    assert.deepEqual(settled.calls, [], "losing the snapshot costs one start");

    fs.writeFileSync(
      path.join(root, "src/unused.ts"),
      "export const unused = 2;\n",
      "utf8",
    );
    const unusedEdit = await runStart();
    assert.deepEqual(
      unusedEdit.calls,
      ["src/unused.ts"],
      "editing a module nothing imports transforms only that module",
    );

    const changedType =
      "export interface Box { value: number; label: string }\n";
    const typeEdit = await runStart(() => {
      fs.writeFileSync(typeFile, changedType, "utf8");
    });
    assert.equal(
      typeEdit.staticKey,
      settled.staticKey,
      "a content edit changes no project-wide static input",
    );
    assert.deepEqual(
      [...typeEdit.calls].sort(),
      ["src/a.ts", "src/b.ts", "src/entry.ts", "src/types.ts"],
      "changing a type between key computation and transform transforms its dependents and itself",
    );
    const afterTypeEdit = await runStart();
    assert.equal(afterTypeEdit.staticKey, settled.staticKey);
    assert.deepEqual(
      afterTypeEdit.calls,
      [],
      "the next unchanged start reuses the results generated after the edit",
    );
    assert.ok(
      afterTypeEdit.results
        .get("src/a.ts")
        .output[0].data.dependencyTexts[typeFile].includes("label: string"),
      "the reused dependent result carries the dependency state it was transformed from",
    );

    fs.writeFileSync(
      globalType,
      "declare global { interface GlobalEvidence { value: number; label: string } }\n",
      "utf8",
    );
    const globalEdit = await runStart();
    assert.deepEqual(
      [...globalEdit.calls].sort(),
      [...modules].sort(),
      "editing a global declaration transforms every module that records it",
    );

    environment[ENV_NAME] = "two";
    const envEdit = await runStart();
    assert.equal(envEdit.staticKey, settled.staticKey);
    assert.deepEqual(
      envEdit.calls,
      ["src/b.ts"],
      "changing a recorded environment value transforms only its reader",
    );

    fs.writeFileSync(
      nodeModulesType,
      "export interface NodeType { value: number; label: string }\n",
      "utf8",
    );
    const nodeModulesEdit = await runStart();
    assert.deepEqual(
      nodeModulesEdit.calls,
      ["src/a.ts"],
      "editing a type under node_modules transforms only its dependent module",
    );

    fs.writeFileSync(
      siblingType,
      "export interface SiblingType { value: number; label: string }\n",
      "utf8",
    );
    const siblingEdit = await runStart();
    assert.deepEqual(
      siblingEdit.calls,
      ["src/entry.ts"],
      "editing a sibling-project type transforms only its dependent module",
    );

    fs.writeFileSync(unreachableFile, "unreachable v2\n", "utf8");
    const unreachableEdit = await runStart();
    assert.deepEqual(
      unreachableEdit.calls,
      [],
      "editing an external path no module reaches transforms nothing",
    );

    fs.writeFileSync(reachedFile, "reached v2\n", "utf8");
    const reachedEdit = await runStart();
    assert.deepEqual(
      reachedEdit.calls,
      ["src/a.ts"],
      "editing a recorded external path transforms its dependent module",
    );

    fs.writeFileSync(
      path.join(root, "src/added-global.d.ts"),
      "declare global { interface AddedGlobal { value: number } }\n",
      "utf8",
    );
    const membershipEdit = await runStart();
    assert.notEqual(membershipEdit.staticKey, settled.staticKey);
    assert.deepEqual(
      [...membershipEdit.calls].sort(),
      [...modules].sort(),
      "a new root file moves the static key and transforms every module",
    );

    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { strict: true, noImplicitReturns: true },
        include: ["src"],
      }),
      "utf8",
    );
    const configEdit = await runStart();
    assert.notEqual(configEdit.staticKey, membershipEdit.staticKey);
    assert.deepEqual(
      [...configEdit.calls].sort(),
      [...modules].sort(),
      "a tsconfig edit moves the static key and transforms every module",
    );

    fs.writeFileSync(
      typeFile,
      "export interface Box { value: number }\n",
      "utf8",
    );
    const restoredType = await runStart();
    assert.deepEqual(
      [...restoredType.calls].sort(),
      ["src/a.ts", "src/b.ts", "src/entry.ts", "src/types.ts"],
      "restoring A from B transforms the restored module and its dependents",
    );

    environment[ENV_NAME] = "one";
    const restoredEnv = await runStart();
    assert.deepEqual(
      restoredEnv.calls,
      ["src/b.ts"],
      "restoring an environment value validates fresh reader evidence",
    );

    fs.writeFileSync(
      path.join(root, "src/unused.ts"),
      "export const unused = 3;\n",
      "utf8",
    );
    volatileModule = "src/unused.ts";
    const declaredVolatile = await runStart();
    assert.deepEqual(declaredVolatile.calls, ["src/unused.ts"]);
    const project = resolveProjectView({ projectRoot: root });
    createSnapshotRecorder(declaredVolatile.runId, undefined, {
      evidenceKey: true,
    }).recordVolatile({ project });
    const afterVolatile = await runStart();
    assert.equal(afterVolatile.staticKey, declaredVolatile.staticKey);
    assert.deepEqual(
      afterVolatile.calls,
      ["src/unused.ts"],
      "a volatile module transforms at every start and no other module does",
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 10 });
    fs.rmSync(externalRoot, {
      force: true,
      recursive: true,
      maxRetries: 10,
    });
    fs.rmSync(fixtureRoot, {
      force: true,
      recursive: true,
      maxRetries: 10,
    });
  }
}
