import assert from "node:assert/strict";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a declared directory is heard through the one above it while that
 * one is declared too, and on its own afterwards.
 *
 * One recursive watch hears both, so a second one costs a handle for nothing.
 * Once the declaration above leaves, its watch goes, and the directory below
 * must not go with it.
 *
 * 1. Declare a file outside the project, and then one in a directory below it too:
 *    only the upper directory is watched, and an edit below is told.
 * 2. Declare the lower file alone: its own directory is watched, and an edit is
 *    told again.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology reports the directories it watches and the edits it hears.
 * @evidence contracts/testing.md#independent-expectations The unit lays out both directories and writes the watched one of each declaration by hand.
 * @evidence contracts/testing.md#distinguishing-cases The same file is edited under both declarations. A watch for each directory fails the first, and one that closes the lower with the upper fails the second.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the file events and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_promotes_a_declared_root_when_its_ancestor_leaves(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export const value = 1;\n",
      "tsconfig.json": JSON.stringify({ files: ["src/main.ts"] }),
    }),
  );
  const outside = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-input-staged-anchor-"),
  );
  const upper = path.join(outside, "a", "one.md");
  const lower = path.join(outside, "a", "b", "two.md");
  const source = path.join(root, "src", "main.ts");
  const watch = new AuthoredTopology(root, () => [source]);
  try {
    watch.topology.refresh(false);
    // The lower file appears before anybody declares it.
    watch.declare([upper]);
    await watch.edit(lower, "initial\n");

    watch.declare([upper, lower]);
    assert.deepEqual(watch.inputRoots, [outside]);
    await watch.topology.whenIdle();
    await watch.editInput(lower, "covered edit\n");

    watch.declare([lower]);
    assert.deepEqual(watch.inputRoots, [path.join(outside, "a")]);
    await watch.topology.whenIdle();
    await watch.editInput(lower, "promoted edit\n");

    assert.deepEqual(
      watch.changes.filter((change) => change.kind !== "project"),
      [],
    );
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
