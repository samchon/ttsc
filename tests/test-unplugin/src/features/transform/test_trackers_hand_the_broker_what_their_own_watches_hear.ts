import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import type { openBrokeredWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/openBrokeredWatch";
import { registerBrokeredMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/registerBrokeredMutationTracker";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies both trackers ask the watch broker for their own directories and
 * judge its events by their own rules.
 *
 * Windows and macOS hear every generation this way. A tracker that asked for
 * too little would take silence for proof and serve an old output. One that
 * passed on no filter would compile again for every write to a cache.
 *
 * 1. Open a project tracker, and report an edit, a new source and writes that no
 *    program reads.
 * 2. Open an input tracker with an input inside and one outside the project, once
 *    for every event and once for renames, and report edits of both.
 * 3. Close each tracker.
 *
 * @evidence contracts/testing.md#behavioral-verification Both constructors, the registration and its sink run whole over real files. Only the opening of the native watch is supplied.
 * @evidence contracts/testing.md#independent-expectations The unit makes every file, so it knows which directories cover them and which events change the program.
 * @evidence contracts/testing.md#distinguishing-cases An edit records a file, a new source records a mutation, and a write below node_modules or beside an input records nothing. A tracker of renames ignores the edit that the other one records.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The registration is an argument, so every system runs what Windows and macOS do, and no process or native watch starts.
 */
export async function test_trackers_hand_the_broker_what_their_own_watches_hear(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "project/node_modules/cache/entry.ts": "",
      "project/src/a.ts": "export {};\n",
      "project/types/b.d.ts": "",
      "shared/c.d.ts": "",
      "shared/other.d.ts": "",
    }),
  );
  const at = (...names: string[]): string => path.join(root, ...names);
  const project = at("project");
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    caseSensitive: () => true,
    watch: () => assert.fail("the broker owns every watch"),
  };

  type Opened = Parameters<typeof openBrokeredWatch>;
  let opened: { locations: Opened[0]; options: Opened[1] } | undefined;
  let closes = 0;
  const register: typeof registerBrokeredMutationTracker = (
    tracker,
    locations,
    allEvents,
    view,
    options,
  ) =>
    registerBrokeredMutationTracker(tracker, locations, allEvents, view, {
      ...options,
      open: (locations, options) => {
        assert.equal(opened, undefined, "one registration for each tracker");
        opened = { locations, options };
        return {
          close: () => void (closes += 1),
          drain: async () => true,
          ready: Promise.resolve(),
        };
      },
    });
  /** What one event makes the tracker record. */
  const judge = (
    tracker: TtscProjectMutationTracker,
    directory: string,
    eventType: string,
    ...names: string[]
  ) => {
    tracker.changes.clear();
    tracker.membershipChanged = false;
    delete tracker.unverified;
    opened!.options.sink.event(directory, path.join(...names), eventType);
    assert.notEqual(tracker.unverified, true, `${names.join("/")}: proof kept`);
    return [[...tracker.changes], tracker.membershipChanged];
  };
  const close = async (tracker: TtscProjectMutationTracker): Promise<void> => {
    assert.equal(tracker.failed, false);
    assert.equal(await tracker.drain!(), true, "the drain is the broker's");
    const before = closes;
    tracker.close();
    assert.deepEqual([tracker.failed, closes - before], [true, 1]);
    opened = undefined;
  };

  // 1. The project's own tree.
  const members = await createProjectMutationTracker(
    [project, at("project", "src"), at("project", "types")].map(
      (directory) => ({ path: directory, relevant: true, signature: "" }),
    ),
    new Set([at("project", "src", "a.ts")]),
    filesystem,
    undefined,
    register,
  );
  assert.deepEqual(opened!.locations, [
    { directory: project, recursive: true },
  ]);
  assert.equal(opened!.options.allEvents, false);
  assert.equal(opened!.options.probeRoot, project);
  const source = at("project", "src", "a.ts");
  assert.deepEqual(judge(members, project, "change", "src", "a.ts"), [
    [source],
    false,
  ]);
  assert.deepEqual(judge(members, project, "rename", "src", "a.ts"), [
    [source],
    true,
  ]);
  TestProject.writeFiles(project, { "src/new.ts": "" });
  assert.deepEqual(
    judge(members, project, "change", "src", "new.ts"),
    [[at("project", "src", "new.ts")], true],
    "a backend can report a new file as a change",
  );
  assert.deepEqual(
    judge(members, project, "rename", "node_modules", "cache", "entry.ts"),
    [[], false],
    "a cache is no part of the program",
  );
  await close(members);

  // 2. The exact inputs, inside the project and outside.
  const inside = at("project", "types", "b.d.ts");
  const outside = at("shared", "c.d.ts");
  const ledger = new TestFailureLedger();
  for (const events of ["all", "rename"] as const) {
    await ledger.rowAsync(`host input tracker (${events})`, async () => {
      const inputs = await createHostInputMutationTracker(
        [inside, outside],
        filesystem,
        new Set([inside, outside]),
        events,
        project,
        undefined,
        undefined,
        register,
      );
      try {
        assert.deepEqual(opened!.locations, [
          { directory: project, recursive: true },
          { directory: at("shared"), names: ["c.d.ts"] },
        ]);
        assert.equal(opened!.options.allEvents, events === "all");
        assert.equal(opened!.options.probeRoot, project);
        for (const [directory, names, file] of [
          [project, ["types", "b.d.ts"], inside],
          [at("shared"), ["c.d.ts"], outside],
        ] as const) {
          assert.deepEqual(
            judge(inputs, directory, "change", ...names),
            [events === "all" ? [file] : [], false],
            `${events}: an edit of ${file}`,
          );
          assert.deepEqual(
            judge(inputs, directory, "rename", ...names),
            [[file], true],
            `${events}: a replaced ${file}`,
          );
        }
        assert.deepEqual(
          judge(inputs, at("shared"), "rename", "other.d.ts"),
          [[], false],
          "a file beside the input",
        );
      } finally {
        await close(inputs);
      }
    });
  }
  ledger.throwIfFailed("brokered host input tracker rows failed");
}
