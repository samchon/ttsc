import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies the look that follows the opening of a watch reports nothing when
 * the watch ended before it.
 *
 * The look waits for its turn. A report after the end would start a build for a
 * watch that is gone.
 *
 * 1. Declare a missing file and end the watch at once.
 * 2. Write the file and let the look have its turn: nothing is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology ends with its look still waiting, and its public reports are read.
 * @evidence contracts/testing.md#independent-expectations An ended watch tells nothing.
 * @evidence contracts/testing.md#distinguishing-cases The same write is reported by a watch that is open, which test_watch_topology_finds_an_input_written_before_its_watch_hears holds.
 * @evidence contracts/testing.md#execution-ownership The unit records the watches and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_looks_at_nothing_once_it_is_closed(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-registration-");
  const input = path.join(root, "closed.md");
  const watch = new AuthoredTopology(root, () => []);
  try {
    watch.declare([input]);
    watch.topology.close();
    fs.writeFileSync(input, "{}\n", "utf8");
    await Promise.resolve();
    assert.deepEqual(watch.changes, []);
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
