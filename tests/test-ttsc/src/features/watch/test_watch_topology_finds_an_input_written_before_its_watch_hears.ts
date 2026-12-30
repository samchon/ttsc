import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies an input written right after its watch opened is reported without an
 * event, and that declaring the same inputs again looks at nothing.
 *
 * A system can hand out a watch before it hears its first event. One look after
 * the opening closes that window. A look at each repeated declaration would
 * turn the watch into polling.
 *
 * 1. Declare a missing file twice and write it with no event: one watch opens, and
 *    the file is reported once.
 * 2. Write it again and declare it again: nothing is reported without an event.
 * 3. End the watch, and require that it closed its directory once.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology opens its watch, takes its look and answers through its public reports.
 * @evidence contracts/testing.md#independent-expectations The one written file is the one report. No event is delivered, so nothing else could find it.
 * @evidence contracts/testing.md#distinguishing-cases The first declaration needs a look and an equal one does not, and both follow an unannounced write.
 * @evidence contracts/testing.md#execution-ownership The unit records the watches and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_finds_an_input_written_before_its_watch_hears(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-registration-");
  const input = path.join(root, "swallowed.md");
  const watch = new AuthoredTopology(root, () => []);
  try {
    // 1.
    watch.declare([input]);
    watch.declare([input]);
    fs.writeFileSync(input, "{}\n", "utf8");
    assert.equal(watch.watchers.length, 1, "an equal declaration opened again");
    await Promise.resolve();
    const report = { kind: "project", path: fs.realpathSync.native(input) };
    assert.deepEqual(watch.changes, [report]);

    // 2.
    fs.writeFileSync(input, '{"updated":true}\n', "utf8");
    watch.declare([input]);
    await Promise.resolve();
    assert.deepEqual(watch.changes, [report], "an equal declaration looked");
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }

  // 3.
  assert.equal(watch.closed.length, 1);
}
