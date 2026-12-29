import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies the look that follows the opening of a watch also opens one on the
 * target of a link that appeared meanwhile.
 *
 * A system tells the events of a target at the target alone. A look that only
 * reads the files behind the link reports the first of them and never hears of
 * another.
 *
 * 1. Declare a glob below a directory that does not exist, then make it a link to
 *    a directory with one matching file, with no event.
 * 2. Require the file as the one report, and a watch on the target.
 * 3. Write a second file there: its event is reported.
 * 4. End the watch, and require one close for every directory it opened.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology takes its look over a real link, opens its watches and answers through its public reports.
 * @evidence contracts/testing.md#independent-expectations The system itself confirms where the link leads. Each written file is one report by its physical name.
 * @evidence contracts/testing.md#distinguishing-cases The first file is found by the look and the second by the new watch alone.
 * @evidence contracts/testing.md#execution-ownership The unit records the watches, delivers the event and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_watches_behind_a_link_that_appears_at_its_opening(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-project-input-registration-link-");
  const outside = TestProject.tmpdir("ttsc-project-input-registration-target-");
  const target = fs.realpathSync.native(outside);
  const link = path.join(root, "linked");
  const first = path.join(outside, "first.md");
  const second = path.join(outside, "second.md");
  const watch = new AuthoredTopology(root, () => []);
  try {
    // 1.
    watch.declare(
      [],
      [path.join(link, "**", "*.md").split(path.sep).join("/")],
    );
    fs.writeFileSync(first, "# first\n", "utf8");
    fs.symlinkSync(
      outside,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
    assert.equal(fs.realpathSync.native(link), target);
    await Promise.resolve();

    // 2.
    assert.deepEqual(watch.changes, [
      { kind: "project", path: fs.realpathSync.native(first) },
    ]);
    assert.ok(
      watch.watchers.some(
        ({ location }) => fs.realpathSync.native(location) === target,
      ),
      "nobody watches the target",
    );

    // 3.
    const changes = await watch.edit(second, "# second\n");
    assert.deepEqual(changes, [
      { kind: "project", path: fs.realpathSync.native(second) },
    ]);
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }

  // 4.
  assert.equal(watch.closed.length, watch.watchers.length);
}
