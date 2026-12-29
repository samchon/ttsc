import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the key holds the projects of every worker of a run, before and
 * after compaction, under the spelling each was delivered by.
 *
 * Metro divides the files among its workers, so no worker knows all projects. A
 * lost document would leave one project out of the next key, and a new global
 * declaration there would not reach the results already stored.
 *
 * 1. Deliver one project from one worker, and another behind a directory link from
 *    a second worker of the same run.
 * 2. Require both in the pending and in the compacted state, with one key for both
 *    states.
 * 3. Add a member to each project, then point the link at a project with other
 *    members, and compare each with an unrelated file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorders write both documents; the reader, the compactor and the key consume them from real directories.
 * @evidence contracts/testing.md#independent-expectations The authored layout names both configs, the link by its own path and not by its target. Which edits change a program follows from the authored includes. A digest check keeps a nonce from standing for a moved key.
 * @evidence contracts/testing.md#distinguishing-cases Two workers with one project each, pending against compacted, a member of either project, a moved link and an unread file, each restored to the first key.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the workspace. Recorder calls stand in for deliveries, so no Metro process or compiler starts.
 */
export function test_cache_key_tracks_compacted_worker_projects(): void {
  const repo = fs.realpathSync.native(TestProject.tmpdir("ttsc-metro-union-"));
  const app = path.join(repo, "app");
  TestProject.writeFiles(repo, {
    "app/tsconfig.json": '{"include":["src"]}',
    "app/src/index.ts": "export const app = 1;\n",
    ...Object.fromEntries(
      ["ui", "first", "second"].flatMap((name) => [
        [`${name}/tsconfig.json`, '{"include":["src"]}'],
        [`${name}/src/index.ts`, `export const ${name} = 1;\n`],
      ]),
    ),
    "second/src/more.ts": "export const more = 1;\n",
  });
  const link = path.join(repo, "linked");
  const point = (target: string) => {
    fs.rmSync(link, { force: true, recursive: true });
    fs.symlinkSync(
      path.join(repo, target),
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
  };
  point("first");
  const key = (runId?: string) => {
    const value = computeProjectFingerprint({ projectRoot: app, runId });
    assert.match(value, /^[a-f0-9]{64}$/);
    return value;
  };

  const run = prepareSnapshot(app);
  const cold = key(run);
  const epoch = readSnapshotState(app)?.id;
  for (const name of ["ui", "linked"])
    createSnapshotRecorder(run).record({
      project: resolveProjectView({
        filename: path.join(repo, name, "src", "index.ts"),
        projectRoot: app,
      }),
    });
  const expected = {
    id: epoch,
    projects: ["linked", "ui"].map((name) =>
      path.join(repo, name, "tsconfig.json"),
    ),
  };
  assert.deepEqual(readSnapshotState(app), expected, "pending");
  const stable = key();
  assert.notEqual(stable, cold);
  prepareSnapshot(app);
  assert.deepEqual(readSnapshotState(app), expected, "compacted");
  assert.equal(key(), stable, "a compaction moves no key");

  const ledger = new TestFailureLedger();
  ledger.row("unrelated file keeps key stable", () => {
    fs.writeFileSync(path.join(repo, "unread.d.ts"), "declare const no: 1;\n");
    assert.equal(key(), stable);
  });
  for (const project of ["ui", "first"]) {
    ledger.row(`member added and removed in ${project}`, () => {
      const member = path.join(repo, project, "src", "late.d.ts");
      fs.writeFileSync(member, "declare const late: 1;\n");
      try {
        assert.notEqual(key(), stable, `a member joined ${project}`);
      } finally {
        fs.rmSync(member, { force: true });
      }
      assert.equal(key(), stable);
    });
  }
  ledger.row("retargeting linked project moves and restores key", () => {
    point("second");
    assert.notEqual(key(), stable, "the link names another project");
    point("first");
    assert.equal(key(), stable);
  });
  ledger.throwIfFailed("compacted worker project tracking");
}
