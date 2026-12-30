import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a refused watch on the project is told once, is not tried again at
 * once, and is tried again when the same inputs are declared next.
 *
 * Nothing above the project may serve in its place: such a watch would hear
 * every project beside it. So the inputs stay unheard until the system has a
 * watch again, and the next build gives the occasion to ask.
 *
 * 1. Refuse the first watch for want of descriptors: one attempt, one error and
 *    one told loss of the project, and no watched directory.
 * 2. Declare the same inputs again: the second attempt succeeds, the project is
 *    watched, and the loss is not told again.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology opens its watches and answers through its attempts, errors, told losses and watched directories.
 * @evidence contracts/testing.md#independent-expectations The unit refuses the first attempt alone and knows the project's directory.
 * @evidence contracts/testing.md#distinguishing-cases The declarations are equal and differ in what came before. A retry inside the first one would give a second attempt there.
 * @evidence contracts/testing.md#execution-ownership The unit authors the refusal and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_retries_a_refused_input_watch_at_the_next_declaration(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-retry-");
  const project = fs.realpathSync.native(root);
  const input = path.join(root, "api", "schema.json");
  const errors: [string, unknown][] = [];
  let attempts = 0;
  const watch = new AuthoredTopology(
    root,
    () => [],
    {},
    {
      refuse: () => {
        if (++attempts === 1)
          throw Object.assign(new Error("descriptor limit"), {
            code: "EMFILE",
          });
      },
      report: (location, error) =>
        errors.push([
          fs.realpathSync.native(location),
          (error as NodeJS.ErrnoException).code,
        ]),
    },
  );
  try {
    // 1.
    watch.declare([input]);
    await Promise.resolve();
    assert.equal(attempts, 1, "a refused watch was tried again at once");
    assert.deepEqual(errors, [[project, "EMFILE"]]);
    assert.deepEqual(watch.unavailable, [[project]]);
    assert.deepEqual(watch.inputRoots, []);

    // 2.
    watch.declare([input]);
    assert.equal(attempts, 2, "an equal declaration did not try again");
    assert.deepEqual(watch.inputRoots, [project]);
    assert.deepEqual(watch.unavailable, [[project]], "the loss was told twice");
    assert.deepEqual(watch.changes, []);
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
