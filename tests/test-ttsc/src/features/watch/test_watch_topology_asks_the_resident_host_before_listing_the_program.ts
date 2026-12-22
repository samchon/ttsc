import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a directory event asks the resident host about the paths it named,
 * and lists the Program only where no host can tell (samchon/ttsc#2145).
 *
 * Every created, renamed or deleted source listed the whole Program in a
 * compiler of its own, on the thread that hears the file system, before the
 * build that loads the same Program once more.
 *
 * 1. Create and delete a file the host says selects nothing: one question each, no
 *    listing and no build.
 * 2. Create one the host says moves membership: one question, one invalidation, no
 *    listing, and no second one while its build is awaited. The build's report
 *    makes it a member.
 * 3. Create 100 files in one burst: one question names them all.
 * 4. Delete a member: an invalidation without a question.
 * 5. Create a file no host can judge: the compiler lists in the background, a
 *    member's edit is reported meanwhile, and the listing's new member is a
 *    Program change.
 * 6. Create a file in a project the watched one references: the host's "same" is
 *    about its own Program, so both are listed.
 * 7. Create one the host says moves membership: the build's report covers its own
 *    project, and the referenced one is listed once more.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications over real files; its questions, its listings and the changes it reports are counted.
 * @evidence contracts/testing.md#independent-expectations The test authors each answer and the membership behind it, so the expected counts follow from the authored answer alone.
 * @evidence contracts/testing.md#distinguishing-cases Each of the three answers runs; creation, deletion, a burst, a member's deletion and an edit during a held listing differ in one respect each.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project, recorded watchers and held listing; no compiler, host or OS subscription starts.
 */
export async function test_watch_topology_asks_the_resident_host_before_listing_the_program(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-candidates-"),
  );
  const at = (name: string): string => path.join(root, "src", name);
  const main = at("main.ts");
  fs.mkdirSync(path.dirname(main));
  fs.writeFileSync(main, "export const a = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );

  let answer: WatchMembershipAnswer = "same";
  let members = [main];
  let listings = 0;
  let background = 0;
  let released: () => void = () => {};
  let topologyChanges = 0;
  const questions: string[][] = [];
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async (paths) => {
        questions.push(paths.map((file) => path.basename(file)).sort());
        return answer;
      },
      onTopologyChange: () => topologyChanges++,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      listings++;
      return members;
    },
    undefined,
    undefined,
    async () => {
      background++;
      await new Promise<void>((resolve) => (released = resolve));
      return members;
    },
  );
  const reset = (): void => {
    questions.length = changes.length = 0;
    listings = background = topologyChanges = 0;
  };
  const rename = async (...files: string[]): Promise<void> => {
    for (const file of files)
      deliverWatchEvent(recorder.watchers, file, "rename");
    await topology.whenIdle();
  };
  const invalidated = (): string[] =>
    changes.map((change) => {
      assert.equal(change.kind, "compiler");
      assert.equal("invalidate" in change && change.invalidate, true);
      return path.basename(String(change.path));
    });
  // The build an invalidation starts, with the membership it reports.
  const build = async (): Promise<void> => {
    topology.refresh(true, members, undefined, Date.now());
    await topology.whenIdle();
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();

    // 1. Outside the Program and staying there.
    for (const exists of [true, false]) {
      reset();
      if (exists) fs.writeFileSync(at("excluded.ts"), "");
      else fs.rmSync(at("excluded.ts"));
      await rename(at("excluded.ts"));
      assert.deepEqual(questions, [["excluded.ts"]]);
      assert.deepEqual([listings, background, changes], [0, 0, []]);
    }

    // 2. A new member.
    reset();
    answer = "moved";
    fs.writeFileSync(at("added.ts"), "export {};\n");
    await rename(at("added.ts"));
    await rename(at("added.ts"));
    assert.deepEqual(questions, [["added.ts"]]);
    assert.deepEqual(invalidated(), ["added.ts"]);
    members = [main, at("added.ts")];
    await build();
    assert.deepEqual([listings, background], [0, 0]);
    reset();
    fs.writeFileSync(at("added.ts"), "export const added = 1;\n");
    deliverWatchEvent(recorder.watchers, at("added.ts"), "change");
    await topology.whenIdle();
    assert.deepEqual(changes, [{ kind: "compiler", path: at("added.ts") }]);

    // 3. One burst.
    reset();
    const burst = Array.from({ length: 100 }, (_, index) =>
      at(`burst${String(index).padStart(3, "0")}.ts`),
    );
    for (const file of burst) fs.writeFileSync(file, "export {};\n");
    await rename(...burst);
    assert.deepEqual(questions, [burst.map((file) => path.basename(file))]);
    assert.equal(invalidated().length, 100);
    members = [...members, ...burst];
    await build();
    assert.deepEqual([listings, background], [0, 0]);

    // 4. A member that left.
    reset();
    answer = "same";
    fs.rmSync(at("added.ts"));
    await rename(at("added.ts"));
    assert.deepEqual(questions, [], "its absence needs no question");
    assert.deepEqual(invalidated(), ["added.ts"]);
    members = members.filter((file) => file !== at("added.ts"));
    await build();
    assert.deepEqual([listings, background], [0, 0]);

    // 5. Nobody knows.
    reset();
    answer = "unknown";
    fs.writeFileSync(at("listed.ts"), "export {};\n");
    deliverWatchEvent(recorder.watchers, at("listed.ts"), "rename");
    await waitFor(() => background !== 0, "the listing starts", bounded());
    assert.deepEqual([listings, background], [0, 1]);
    fs.writeFileSync(main, "export const a = 2;\n");
    deliverWatchEvent(recorder.watchers, main, "change");
    await waitFor(() => changes.length !== 0, "the edit", bounded());
    assert.deepEqual(
      changes,
      [{ kind: "compiler", path: main }],
      "a listing holds no edit back",
    );
    changes.length = 0;
    members = [...members, at("listed.ts")];
    released();
    await topology.whenIdle();
    assert.deepEqual([listings, background], [0, 1]);
    assert.ok(
      topologyChanges + changes.length !== 0,
      "the listing's new member starts a build",
    );
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
  await verifyReferences();
}

/** 6 and 7. */
async function verifyReferences(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-candidates-references-"),
  );
  const app = path.join(root, "app");
  const lib = path.join(root, "lib");
  const members = new Map(
    [app, lib].map((project) => [project, path.join(project, "main.ts")]),
  );
  for (const [project, main] of members) {
    fs.mkdirSync(project);
    fs.writeFileSync(main, "export {};\n");
    fs.writeFileSync(
      path.join(project, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { composite: true },
        files: ["main.ts"],
        ...(project === app ? { references: [{ path: "../lib" }] } : {}),
      }),
    );
  }
  let answer: WatchMembershipAnswer = "same";
  const questions: (readonly string[])[] = [];
  const listed: string[] = [];
  const direct: string[] = [];
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: app,
      files: [],
      projectRoot: app,
      tsconfig: path.join(app, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async (paths) => {
        questions.push(paths);
        return answer;
      },
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    (project) => {
      direct.push(project.root);
      return [members.get(project.root)!];
    },
    undefined,
    undefined,
    async (project) => {
      listed.push(project.root);
      return [members.get(project.root)!];
    },
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();
    const added = path.join(lib, "added.ts");
    fs.writeFileSync(added, "export {};\n");
    deliverWatchEvent(recorder.watchers, added, "rename");
    await topology.whenIdle();
    assert.deepEqual(questions, [[added]]);
    assert.deepEqual(listed.sort(), [app, lib], "the host knows app alone");
    assert.deepEqual(changes, []);

    // 7.
    answer = "moved";
    const moved = path.join(app, "moved.ts");
    fs.writeFileSync(moved, "export {};\n");
    deliverWatchEvent(recorder.watchers, moved, "rename");
    await topology.whenIdle();
    assert.equal(changes.length, 1);
    for (const expected of [[lib], []]) {
      direct.length = 0;
      topology.refresh(
        true,
        [members.get(app)!],
        undefined,
        Date.now() + 5_000,
      );
      await topology.whenIdle();
      assert.deepEqual(direct, expected, "the report says nothing about lib");
    }
  } finally {
    topology.close();
  }
}

/** Fail an observation the topology never answers instead of waiting forever. */
function bounded(): { check: () => void } {
  const limit = Date.now() + 30_000;
  return { check: () => assert.ok(Date.now() < limit, "never observed") };
}
