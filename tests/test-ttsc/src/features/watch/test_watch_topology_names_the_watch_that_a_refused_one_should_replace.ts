import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a watch stays named among the watched directories when the one that
 * should replace it is refused.
 *
 * The open watch lies above and still hears the new input. A list without it
 * would tell the user that nobody does.
 *
 * 1. Declare an input whose directory gets a watch.
 * 2. Declare one below it instead, whose directory is refused: the error names
 *    that directory, and the first one stays in the list.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology opens its watches and answers through its errors and watched directories.
 * @evidence contracts/testing.md#independent-expectations The unit refuses the second attempt alone and lays out both directories.
 * @evidence contracts/testing.md#distinguishing-cases The first directory is wanted by the first declaration and not by the second, so a list of wanted directories loses it.
 * @evidence contracts/testing.md#execution-ownership The unit authors the refusal and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_names_the_watch_that_a_refused_one_should_replace(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-report-project-");
  const first = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-input-report-first-"),
  );
  const second = path.join(first, "second");
  fs.mkdirSync(second);
  const errors: string[] = [];
  let attempts = 0;
  const watch = new AuthoredTopology(
    root,
    () => [],
    {},
    {
      refuse: () => {
        if (++attempts === 2) throw new Error("refused");
      },
      report: (location) => errors.push(fs.realpathSync.native(location)),
    },
  );
  try {
    // 1.
    watch.declare([path.join(first, "first.json")]);
    assert.deepEqual(watch.inputRoots, [first]);

    // 2. An outside file is watched from above its own directory, so this one
    // asks for the second directory and not for the open first one.
    watch.declare([path.join(second, "inner", "second.json")]);
    assert.deepEqual(errors, [second]);
    assert.deepEqual(watch.inputRoots, [first]);
    assert.deepEqual(watch.changes, []);
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
  await Promise.resolve();
}
