import { TestProject } from "@ttsc/testing";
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

/** How many projects without a config the documentation says are kept. */
const KEPT = 32;

/**
 * Verifies a Metro snapshot grows with the projects its key walks and with
 * nothing else, and that a forgotten project cannot return to an old key.
 *
 * A snapshot lives as long as the checkout. A path that only one result needs
 * belongs to that result's evidence, and a deleted package must not stay for
 * ever, yet dropping either one early would serve stale output or cost a whole
 * transform.
 *
 * 1. Deliver every project twice from one worker, and require one document that
 *    names the unwalked ones alone and one write for each of them. Deliver them
 *    again after a compaction and require no write.
 * 2. Restart unchanged, then remove as many configs as are kept, restore them, and
 *    require the first key each time.
 * 3. Remove one more, and require a new epoch that still names every project whose
 *    config exists. Restore them all with one new global declaration, and
 *    require a key that no start before the drop had.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder, compactor and static key run over a real workspace, with the recorder's writes counted at its operations boundary.
 * @evidence contracts/testing.md#independent-expectations The authored layout names the unwalked projects, the documented limit is written here as a literal, and key equality follows from which configs exist.
 * @evidence contracts/testing.md#distinguishing-cases Separates the walked project from the others, a repeated project from a new one, an unchanged restart, the limit from one above it, a kept project from a dropped one, and a return below the limit from a return above it.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the workspace. Recorder calls stand in for deliveries, so no Metro process or compiler starts.
 */
export function test_snapshot_records_only_the_projects_its_key_reads(): void {
  const repo = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-snapshot-bound-"),
  );
  const app = path.join(repo, "app");
  const names = Array.from({ length: KEPT + 2 }, (_, index) => `p${index}`);
  const config = (name: string) => path.join(repo, name, "tsconfig.json");
  TestProject.writeFiles(repo, {
    "app/tsconfig.json": '{"include":["src"]}',
    "app/src/index.ts": "export const app = 1;\n",
    ...Object.fromEntries(
      names.flatMap((name) => [
        [`${name}/tsconfig.json`, '{"include":["src"]}'],
        [`${name}/src/index.ts`, `export const ${name} = 1;\n`],
      ]),
    ),
  });
  const start = () => {
    const runId = prepareSnapshot(app);
    const key = computeProjectFingerprint({ projectRoot: app, runId });
    assert.match(key, /^[a-f0-9]{64}$/);
    const state = readSnapshotState(app);
    assert.ok(state);
    return { key, runId, state };
  };

  // 1. One worker delivers every project.
  const first = start();
  let writes = 0;
  const recorder = createSnapshotRecorder(first.runId, {
    mkdirSync: fs.mkdirSync,
    renameSync: fs.renameSync,
    rmSync: fs.rmSync,
    writeFileSync: ((...args: Parameters<typeof fs.writeFileSync>) => {
      writes += 1;
      fs.writeFileSync(...args);
    }) as typeof fs.writeFileSync,
  });
  const deliver = (name: string) =>
    recorder.record({
      project: resolveProjectView({
        filename: path.join(repo, name, "src", "index.ts"),
        projectRoot: app,
      }),
    });
  deliver("app");
  assert.equal(writes, 0, "the key walked this project");
  for (const name of names) deliver(name);
  assert.equal(writes, names.length, "each new project is written once");
  for (const name of ["app", ...names]) deliver(name);
  assert.equal(writes, names.length, "a known project writes nothing");

  const walked = start();
  assert.deepEqual(walked.state, {
    id: first.state.id,
    projects: names.map(config).sort(),
  });
  // A dev server's worker outlives the start of another build beside it.
  for (const name of names) deliver(name);
  assert.equal(writes, names.length, "a compaction makes no project new");
  const baseline = JSON.parse(
    fs.readFileSync(
      path.join(
        app,
        "node_modules/.cache/ttsc/metro/snapshot",
        `key-baseline-${walked.runId}.json`,
      ),
      "utf8",
    ),
  );
  assert.equal(baseline.projects.length, names.length + 1);
  assert.deepEqual(
    Object.keys(baseline).sort(),
    ["projects", "runId", "version"],
    "no worker compares a file state",
  );

  // 2. An unchanged start and a branch that comes back keep every result.
  assert.equal(start().key, walked.key);
  const remove = (gone: readonly string[]) => {
    for (const name of gone) fs.rmSync(config(name));
  };
  const restore = (gone: readonly string[]) => {
    for (const name of gone)
      fs.writeFileSync(config(name), '{"include":["src"]}');
  };
  const atLimit = names.slice(0, KEPT);
  remove(atLimit);
  const away = start();
  assert.notEqual(away.key, walked.key);
  assert.deepEqual(away.state.projects, walked.state.projects);
  assert.equal(away.state.id, walked.state.id);
  assert.equal(start().key, away.key);
  restore(atLimit);
  assert.equal(start().key, walked.key, "a project that returns is reused");

  // 3. One more is too many. What exists stays; what is gone is forgotten.
  const above = names.slice(0, KEPT + 1);
  remove(above);
  const forgotten = start();
  assert.deepEqual(forgotten.state.projects, [config(names.at(-1)!)]);
  assert.notEqual(forgotten.state.id, walked.state.id);
  assert.equal(start().key, forgotten.key, "forgetting costs one start");
  restore(above);
  TestProject.writeFiles(repo, {
    "p0/src/late.d.ts": "declare global { interface Late { value: 1 } }\n",
  });
  const returned = start();
  // The key does not walk the returned project before a worker delivers it, so
  // only the epoch keeps it away from results that never saw the declaration.
  assert.equal(returned.key, forgotten.key);
  assert.ok(![first.key, walked.key, away.key].includes(returned.key));
}
