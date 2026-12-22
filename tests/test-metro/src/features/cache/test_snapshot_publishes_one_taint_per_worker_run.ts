import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestMetroRuntime } from "../../internal/metro-runtime";

/**
 * Verifies one taint invalidates one epoch even when a worker stays alive.
 *
 * 1. Refute a baseline repeatedly and count worker document replacements.
 * 2. Add an input before compaction and require the taint to survive.
 * 3. Compact and deliver old observations again without rotating the epoch.
 * 4. Add a new input after compaction without publishing the old taint again.
 *
 * @evidence contracts/testing.md#behavioral-verification Worker files, merged state and epoch come from real deliveries and compaction.
 * @evidence contracts/testing.md#independent-expectations A fixed old timestamp marks untouched files. Atomic replacements create fresh files.
 * @evidence contracts/testing.md#distinguishing-cases Repeated deliveries, a pending taint, a claimed taint and new paths exercise distinct writes.
 * @evidence contracts/testing.md#execution-ownership The unit owns the project and its snapshot directory.
 */
export async function test_snapshot_publishes_one_taint_per_worker_run(): Promise<void> {
  const api = await TestMetroRuntime.loadFingerprint();
  const root = TestProject.tmpdir("ttsc-metro-environment-");
  TestProject.writeFiles(root, {
    "tsconfig.json": '{"files":["index.ts"]}',
    "index.ts": "export const value = 1;\n",
  });
  const project = api.resolveProjectView({ projectRoot: root });
  const environment = { MODE: "development" };
  const firstRun = api.prepareSnapshot(root);
  const key = (env: NodeJS.ProcessEnv, runId?: string): string =>
    api.computeProjectFingerprint({
      projectRoot: root,
      environment: env,
      runId,
    });
  key(environment, firstRun);
  const worker = api.createSnapshotRecorder(firstRun);
  const directory = path.join(root, "node_modules/.cache/ttsc/metro/snapshot");
  const documents = () =>
    fs
      .readdirSync(directory)
      .filter(
        (name) =>
          name.startsWith("graph-inputs.worker-") && name.endsWith(".json"),
      )
      .map((name) => path.join(directory, name));
  const marker = new Date("2000-01-01T00:00:00Z");
  const deliver = (files: string[]): number => {
    for (const file of documents()) fs.utimesSync(file, marker, marker);
    worker.recordMany({
      project,
      environmentInputs: environment,
      inputs: files.map((file) => ({ file: path.join(root, file) })),
    });
    return documents().filter(
      (file) => fs.statSync(file).mtimeMs !== marker.getTime(),
    ).length;
  };
  assert.equal(deliver([]), 1);
  for (let i = 0; i < 5; ++i) assert.equal(deliver([]), 0);
  assert.equal(deliver(["new.ts"]), 1);
  assert.equal(api.readSnapshotState(root).tainted, true);
  api.prepareSnapshot(root);
  const epoch = api.readSnapshotState(root).id;
  assert.ok(epoch);
  assert.equal(deliver(["new.ts"]), 0);
  api.prepareSnapshot(root);
  assert.equal(api.readSnapshotState(root).id, epoch);
  assert.equal(deliver(["later.ts"]), 1);
  assert.equal(api.readSnapshotState(root).tainted, false);
  api.prepareSnapshot(root);
  assert.equal(api.readSnapshotState(root).id, epoch);
}
