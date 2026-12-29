import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies an input is reported once when its event comes before the look that
 * follows the opening of its watch.
 *
 * Both find the same write. A second report would build again for nothing at
 * the start of each watch.
 *
 * 1. Declare a missing file, write it and deliver its event at once.
 * 2. Let the look follow, and require one report.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology takes the event and its own look and answers through its public reports.
 * @evidence contracts/testing.md#independent-expectations One write is one report.
 * @evidence contracts/testing.md#distinguishing-cases The event comes first here; without an event the look alone finds the file, which test_watch_topology_finds_an_input_written_before_its_watch_hears holds.
 * @evidence contracts/testing.md#execution-ownership The unit delivers the event and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_reports_an_input_once_that_an_event_and_a_look_find(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-registration-");
  const input = path.join(root, "backend.md");
  const watch = new AuthoredTopology(root, () => []);
  try {
    watch.declare([input]);
    assert.deepEqual(await watch.edit(input, "{}\n"), [
      { kind: "project", path: fs.realpathSync.native(input) },
    ]);
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
