import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies the inputs of a healthy watch are still looked at when the system
 * refuses the watch of another declared input.
 *
 * One directory that cannot be watched must not take the others along, and the
 * user has to learn which inputs are not heard.
 *
 * 1. Declare an input in the project and one in a directory whose watch the system
 *    refuses for want of resources.
 * 2. Write the first with no event: it is reported once.
 * 3. Require the one error of the system, and one told loss of one directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology opens what it can, takes its look and answers through its public reports.
 * @evidence contracts/testing.md#independent-expectations The unit refuses one directory by its physical name, so exactly that error and that loss exist.
 * @evidence contracts/testing.md#distinguishing-cases The two inputs are declared together and differ in what the system answers for their directory.
 * @evidence contracts/testing.md#execution-ownership The unit authors the refusal and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_looks_beside_a_refused_watch(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-registration-mixed-");
  const outside = TestProject.tmpdir(
    "ttsc-project-input-registration-unavailable-",
  );
  const healthy = path.join(root, "healthy.md");
  const errors: unknown[] = [];
  const watch = new AuthoredTopology(
    root,
    () => [],
    {},
    {
      refuse: (location) => {
        if (
          fs.realpathSync.native(location) === fs.realpathSync.native(outside)
        )
          throw Object.assign(new Error("no watch is left"), {
            code: "ENOSPC",
          });
      },
      report: (_location, error) => errors.push(error),
    },
  );
  try {
    watch.declare([healthy, path.join(outside, "unavailable.md")]);
    fs.writeFileSync(healthy, "{}\n", "utf8");
    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(watch.changes, [
      { kind: "project", path: fs.realpathSync.native(healthy) },
    ]);
    assert.deepEqual(
      errors.map((error) => (error as NodeJS.ErrnoException).code),
      ["ENOSPC"],
    );
    assert.deepEqual(
      watch.unavailable.map((directories) => directories.length),
      [1],
    );
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
