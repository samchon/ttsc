import assert from "node:assert/strict";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a watch that is ended from its own error report opens no further
 * directory.
 *
 * The report comes in the middle of a pass over the declared directories. A
 * watch opened after the end would never be closed.
 *
 * 1. Declare inputs in two directories outside the project, and refuse the first.
 * 2. End the watch inside the error report: no second attempt and no open watch.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology is ended inside its own callback, and its attempts and watches are read.
 * @evidence contracts/testing.md#independent-expectations One directory was asked for when the end came, and an ended watch asks for none.
 * @evidence contracts/testing.md#distinguishing-cases Two directories are declared, so a pass that goes on makes a second attempt.
 * @evidence contracts/testing.md#execution-ownership The unit authors the refusal and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_opens_nothing_after_an_error_ended_it(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-close-project-");
  const first = TestProject.tmpdir("ttsc-project-input-close-first-");
  const second = TestProject.tmpdir("ttsc-project-input-close-second-");
  let attempts = 0;
  const watch: AuthoredTopology = new AuthoredTopology(
    root,
    () => [],
    {},
    {
      refuse: () => {
        if (++attempts === 1) throw new Error("refused");
      },
      report: () => watch.topology.close(),
    },
  );
  try {
    watch.declare([
      path.join(first, "first.json"),
      path.join(second, "second.json"),
    ]);
    await Promise.resolve();
    assert.equal(attempts, 1, "the pass went on after the end");
    assert.deepEqual(watch.watchers, [], "a watch was opened after the end");
    assert.deepEqual(watch.changes, []);
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
