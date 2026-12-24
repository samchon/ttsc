import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { pathIdentityKey } from "../../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";

/**
 * Verifies a delivered project outside Metro's walk keys its membership.
 *
 * A worker compiles a sibling package under that package's own config, so a
 * global declaration joining it by root selection alone must move the key.
 *
 * 1. Deliver an app module and an unreferenced sibling package's module, and
 *    require the next key to walk the sibling and only the sibling.
 * 2. Add, remove, rename, nest and exclude declarations in the sibling.
 * 3. Taint a run whose compile reads a declaration its key never saw.
 * 4. Record nothing for a referenced package the key already walks; under an
 *    ancestor config and no app config, record a sibling and require an app
 *    declaration to move the key still.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder, compactor and key owner run over a real monorepo layout; keys and the persisted snapshot are the observed results.
 * @evidence contracts/testing.md#independent-expectations Authored files decide which keys must differ: a declaration the sibling's include admits moves the key, and an excluded one or an unchanged rerun keeps it.
 * @evidence contracts/testing.md#distinguishing-cases Covers the walked app, an unwalked sibling, add, removal, rename, a new directory, an excluded directory, a removed config, a late declaration against a matching walked file, a referenced package, and an ancestor config enclosing both the app and a recorded sibling.
 * @evidence contracts/testing.md#execution-ownership The Metro unit runner discovers this function by filename. Recorder calls stand in for worker deliveries and start no Metro process or native compiler.
 */
export function test_cache_key_walks_delivered_projects_outside_its_walk(): void {
  const repo = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-sibling-"),
  );
  const app = path.join(repo, "apps", "mobile");
  const ui = path.join(repo, "packages", "ui");
  TestProject.writeFiles(repo, {
    "apps/mobile/tsconfig.json": '{"include":["src"]}',
    "apps/mobile/src/index.ts": "export const app = 1;\n",
    "packages/ui/tsconfig.json":
      '{"include":["src"],"exclude":["src/ignored"]}',
    "packages/ui/src/button.ts": "export const button = 1;\n",
  });
  const key = (runId?: string): string => {
    const value = computeProjectFingerprint({ projectRoot: app, runId });
    assert.match(value, /^[a-f0-9]{64}$/, "every observed key is reusable");
    return value;
  };
  const appView = resolveProjectView({
    projectRoot: app,
    filename: path.join(app, "src", "index.ts"),
  });
  const uiView = resolveProjectView({
    projectRoot: app,
    filename: path.join(ui, "src", "button.ts"),
  });
  assert.equal(uiView.tsconfig, path.join(ui, "tsconfig.json"));

  // 1. Both deliveries in one run; only the unwalked sibling is recorded.
  const firstRun = prepareSnapshot(app);
  const unwalked = key(firstRun);
  const firstWorker = createSnapshotRecorder(firstRun);
  firstWorker.recordMany({ inputs: [], project: appView });
  firstWorker.recordMany({ inputs: [], project: uiView });
  assert.deepEqual(readSnapshotState(app)?.projects, [uiView.tsconfig]);

  // 1. The next key walks the sibling and is stable while nothing changes.
  const secondRun = prepareSnapshot(app);
  const walked = key(secondRun);
  assert.notEqual(walked, unwalked, "the recorded sibling joins the key");
  assert.equal(key(), walked, "two unchanged observations share a key");
  const secondWorker = createSnapshotRecorder(secondRun);
  secondWorker.recordMany({ inputs: [], project: uiView });
  assert.deepEqual(readSnapshotState(app)?.projects, [uiView.tsconfig]);
  assert.equal(readSnapshotState(app)?.tainted, false);

  // 2. Membership edits in the sibling move the key; excluded ones do not.
  const extra = path.join(ui, "src", "extra.d.ts");
  fs.writeFileSync(extra, "declare global { interface Theme { x: 1 } }\n");
  const added = key();
  assert.notEqual(added, walked, "an added global declaration moves the key");
  fs.rmSync(extra);
  assert.equal(key(), walked, "removing it restores the walked key");
  fs.writeFileSync(extra, "declare global { interface Theme { x: 1 } }\n");
  fs.renameSync(extra, path.join(ui, "src", "renamed.d.ts"));
  const renamed = key();
  assert.notEqual(renamed, walked, "a renamed declaration moves the key");
  assert.notEqual(renamed, added, "the key tells the two names apart");
  fs.rmSync(path.join(ui, "src", "renamed.d.ts"));
  assert.equal(key(), walked);
  TestProject.writeFiles(ui, {
    "src/deep/nested.d.ts": "declare global { interface Theme { y: 1 } }\n",
  });
  assert.notEqual(key(), walked, "a declaration in a new directory counts");
  fs.rmSync(path.join(ui, "src", "deep"), { recursive: true });
  assert.equal(key(), walked);
  TestProject.writeFiles(ui, {
    "src/ignored/skipped.d.ts": "declare const skipped: 1;\n",
    "scripts/outside.d.ts": "declare const outside: 1;\n",
  });
  assert.equal(key(), walked, "files the sibling does not admit keep the key");

  // 3. A declaration the compile reads after its key was computed taints.
  const thirdRun = prepareSnapshot(app);
  assert.equal(key(thirdRun), walked);
  const observed = (file: string) => ({
    file,
    evidence: {
      identity: pathIdentityKey(file),
      missing: false,
      state: {
        codec: "host" as const,
        hash: createHash("sha256").update(fs.readFileSync(file)).digest("hex"),
      },
    },
  });
  const thirdWorker = createSnapshotRecorder(thirdRun);
  thirdWorker.recordMany({
    inputs: [observed(path.join(ui, "src", "button.ts"))],
    project: uiView,
  });
  assert.equal(
    readSnapshotState(app)?.tainted,
    false,
    "a walked sibling file matches its run baseline",
  );
  const late = path.join(ui, "src", "late.d.ts");
  fs.writeFileSync(late, "declare global { interface Theme { z: 1 } }\n");
  thirdWorker.recordMany({ inputs: [observed(late)], project: uiView });
  assert.equal(readSnapshotState(app)?.tainted, true);
  fs.rmSync(late);
  prepareSnapshot(app);
  const recovered = key();
  assert.equal(key(), recovered);

  // A removed sibling config keys its absence instead of withdrawing reuse.
  const uiConfig = fs.readFileSync(uiView.tsconfig, "utf8");
  fs.rmSync(uiView.tsconfig);
  const removed = key();
  assert.notEqual(removed, recovered);
  assert.equal(key(), removed);
  fs.writeFileSync(uiView.tsconfig, uiConfig);
  assert.equal(key(), recovered);

  // 4. A referenced sibling is walked by the key, so nothing is recorded.
  const referencing = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-referenced-"),
  );
  const referencingApp = path.join(referencing, "apps", "mobile");
  const referencedUi = path.join(referencing, "packages", "ui");
  TestProject.writeFiles(referencing, {
    "apps/mobile/tsconfig.json":
      '{"include":["src"],"references":[{"path":"../../packages/ui"}]}',
    "apps/mobile/src/index.ts": "export const app = 1;\n",
    "packages/ui/tsconfig.json":
      '{"compilerOptions":{"composite":true},"include":["src"]}',
    "packages/ui/src/button.ts": "export const button = 1;\n",
  });
  const referencedRun = prepareSnapshot(referencingApp);
  const referencedKey = computeProjectFingerprint({
    projectRoot: referencingApp,
    runId: referencedRun,
  });
  assert.match(referencedKey, /^[a-f0-9]{64}$/);
  const baseline = JSON.parse(
    fs.readFileSync(
      path.join(
        referencingApp,
        "node_modules",
        ".cache",
        "ttsc",
        "metro",
        "snapshot",
        `key-baseline-${referencedRun}.json`,
      ),
      "utf8",
    ),
  ) as { projects: string[] };
  assert.equal(
    // Baselines spell a Windows volume root in lower case.
    baseline.projects.filter(
      (project) =>
        project.toLowerCase() ===
        path.join(referencedUi, "tsconfig.json").toLowerCase(),
    ).length,
    1,
    "the key walks the referenced package",
  );
  createSnapshotRecorder(referencedRun).recordMany({
    inputs: [],
    project: resolveProjectView({
      projectRoot: referencingApp,
      filename: path.join(referencedUi, "src", "button.ts"),
    }),
  });
  assert.deepEqual(readSnapshotState(referencingApp)?.projects, []);
  prepareSnapshot(referencingApp);
  assert.equal(
    computeProjectFingerprint({ projectRoot: referencingApp }),
    referencedKey,
    "the referenced package's delivery leaves the key unchanged",
  );

  // 4. A recorded sibling does not carve the app out of an ancestor's walk.
  const monorepo = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-ancestor-"),
  );
  const mobile = path.join(monorepo, "apps", "mobile");
  TestProject.writeFiles(monorepo, {
    "tsconfig.json": '{"include":["apps","packages"]}',
    "apps/mobile/src/index.ts": "export const app = 1;\n",
    "packages/ui/tsconfig.json": '{"include":["src"]}',
    "packages/ui/src/button.ts": "export const button = 1;\n",
  });
  const ancestorKey = (): string => {
    const value = computeProjectFingerprint({ projectRoot: mobile });
    assert.match(value, /^[a-f0-9]{64}$/);
    return value;
  };
  const ancestorRun = prepareSnapshot(mobile);
  computeProjectFingerprint({ projectRoot: mobile, runId: ancestorRun });
  createSnapshotRecorder(ancestorRun).recordMany({
    inputs: [],
    project: resolveProjectView({
      projectRoot: mobile,
      filename: path.join(monorepo, "packages", "ui", "src", "button.ts"),
    }),
  });
  assert.equal(readSnapshotState(mobile)?.projects.length, 1);
  prepareSnapshot(mobile);
  const beside = ancestorKey();
  fs.writeFileSync(
    path.join(mobile, "src", "global.d.ts"),
    "declare global { interface Theme { app: 1 } }\n",
  );
  assert.notEqual(
    ancestorKey(),
    beside,
    "an app declaration the ancestor admits still moves the key",
  );
}
