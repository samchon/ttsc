import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies an input outside the project is heard from the nearest directory
 * above it whose watch the system grants, and that no loss is told then.
 *
 * 1. Declare a missing file whose nearest directory and the one above it are
 *    refused.
 * 2. Require the attempts in the order of the directories, an error for each
 *    refusal, a watch on the third directory and no told loss.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology opens its watches and answers through its attempts, errors, told losses and watched directories.
 * @evidence contracts/testing.md#independent-expectations The unit lays out three nested directories and refuses the first two attempts.
 * @evidence contracts/testing.md#distinguishing-cases The third attempt succeeds, so a walk that stops early watches nothing, and one that tells each refusal as a loss reports one. An input inside the project never climbs, which test_watch_topology_retries_a_refused_input_watch_at_the_next_declaration holds.
 * @evidence contracts/testing.md#execution-ownership The unit authors the refusals and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_hears_an_outside_input_from_the_next_directory_above(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-project-");
  const outside = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-input-fallback-"),
  );
  const middle = path.join(outside, "a");
  const nearest = path.join(middle, "b");
  fs.mkdirSync(nearest, { recursive: true });
  const attempts: string[] = [];
  const errors: string[] = [];
  const watch = new AuthoredTopology(
    root,
    () => [],
    {},
    {
      refuse: (location) => {
        attempts.push(fs.realpathSync.native(location));
        if (attempts.length <= 2) throw new Error(`refused ${location}`);
      },
      report: (location) => errors.push(fs.realpathSync.native(location)),
    },
  );
  try {
    watch.declare([path.join(nearest, "missing", "schema.json")]);
    await Promise.resolve();
    assert.deepEqual(attempts, [nearest, middle, outside]);
    assert.deepEqual(errors, [nearest, middle]);
    assert.deepEqual(
      watch.inputRoots.map((directory) => fs.realpathSync.native(directory)),
      [outside],
    );
    assert.deepEqual(watch.unavailable, []);
    assert.deepEqual(watch.changes, []);
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
