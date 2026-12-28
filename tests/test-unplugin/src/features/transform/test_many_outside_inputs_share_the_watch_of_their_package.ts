import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies inputs in more folders than a tracker may watch share one recursive
 * watch for each install or package, with unchanged verdicts.
 *
 * A project of a workspace reads types from dozens of packages. Without a
 * shared watch its tracker gave up, and each delivery read every input again.
 *
 * 1. Track files of seventeen packages of one install, and send events below it.
 * 2. Track files in two folders of each of nine workspace packages.
 * 3. Track files whose only common folder also holds the project.
 *
 * @evidence contracts/testing.md#behavioral-verification createHostInputMutationTracker opens through a supplied watch that records each folder, and its listener is called by the test.
 * @evidence contracts/testing.md#independent-expectations The tree has one `node_modules`, nine `package.json` files and no package around the last group, which fixes the folders to watch.
 * @evidence contracts/testing.md#distinguishing-cases An install against packages, a tracked file against its neighbor and the folder above it, and a common folder that holds the project against ones that do not.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary tree. No native watch runs.
 */
export async function test_many_outside_inputs_share_the_watch_of_their_package(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-many-inputs-"),
  );
  const at = (...segments: string[]): string => path.join(root, ...segments);
  const installed = Array.from({ length: 17 }, (_, index) =>
    at("node_modules", ".pnpm", `p${index}`, "node_modules", "p", "index.d.ts"),
  );
  const authored = Array.from({ length: 18 }, (_, index) =>
    at("packages", `p${index % 9}`, index < 9 ? "src" : "types", "main.d.ts"),
  );
  const unrelated = Array.from({ length: 17 }, (_, index) =>
    at("shared", `s${index}`, "main.d.ts"),
  );
  TestProject.writeFiles(
    root,
    Object.fromEntries(
      [
        ...installed,
        ...authored,
        ...unrelated,
        at("package.json"),
        at("project", "main.ts"),
        ...authored.map((file) =>
          path.join(path.dirname(path.dirname(file)), "package.json"),
        ),
      ].map((file) => [path.relative(root, file), "{}\n"]),
    ),
  );
  const track = async (inputs: string[]) => {
    const watches = new Map<
      string,
      {
        recursive: boolean;
        listener: (eventType: string, filename: string | null) => void;
      }
    >();
    const tracker = await createHostInputMutationTracker(
      inputs,
      {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        watch: (directory, listener, _onError, recursive) => {
          watches.set(directory, { recursive: recursive === true, listener });
          return { close: () => undefined };
        },
      },
      new Set(inputs),
      "all",
      at("project"),
      new Map(inputs.map((input) => [input, "content" as const])),
    );
    return { tracker, watches };
  };
  const ledger = new TestFailureLedger();

  await ledger.rowAsync("one install", async () => {
    const { tracker, watches } = await track(installed);
    assert.equal(tracker.failed, false, "it stays covered");
    assert.deepEqual(
      [...watches].map(([directory, { recursive }]) => [directory, recursive]),
      [[at("node_modules"), true]],
    );
    const { listener } = watches.get(at("node_modules"))!;
    const input = path.relative(at("node_modules"), installed[16]!);
    for (const [eventType, filename, expected] of [
      ["change", input, "change"],
      ["change", path.join(path.dirname(input), "index.js"), undefined],
      ["rename", path.join(".pnpm", "p16"), "mutation"],
    ] as const)
      ledger.row(`${eventType} of ${filename}`, () => {
        tracker.changes.clear();
        tracker.membershipChanged = false;
        listener(eventType, filename);
        assert.equal(
          tracker.changes.size === 0
            ? undefined
            : tracker.membershipChanged
              ? "mutation"
              : "change",
          expected,
        );
      });
  });
  await ledger.rowAsync("nine workspace packages", async () => {
    const { tracker, watches } = await track(authored);
    assert.equal(tracker.failed, false, "they stay covered");
    assert.deepEqual(
      [...watches.keys()].sort(),
      Array.from({ length: 9 }, (_, index) => at("packages", `p${index}`)),
    );
  });
  await ledger.rowAsync("folders without a package of their own", async () => {
    const { tracker, watches } = await track(unrelated);
    assert.equal(tracker.failed, true, "no watch may contain the project");
    assert.equal(watches.size, 0);
  });
  ledger.throwIfFailed("the watches of inputs outside the project");
}
