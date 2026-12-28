import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { passClock } from "../../../../utils/src/internal/passClock";
import { nextTurn, openWatchWorker } from "../../internal/authorWatchChannel";

/**
 * Verifies the worker's end of a watch moves its membership revision, and the
 * time that revision began, by each change that can move the program's files
 * and by no plain edit.
 *
 * A revision that an edit moves drops the report of a build that is right. One
 * that a config leaves alone applies a report of files that are gone.
 *
 * 1. Report at the revision of a new watch: it is applied.
 * 2. Tell of an edit, then report: the same revision and time stand.
 * 3. Tell of a config, an invalidation or a moved topology, then report: the next
 *    revision is sent and stands, with a time not before the change.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual worker entry serves an authored topology, and the case reads the sent revisions and the times that reach the topology.
 * @evidence contracts/testing.md#independent-expectations Each of three changes counts once, and a time read just before the change bounds the time of its revision.
 * @evidence contracts/testing.md#distinguishing-cases Before each of the three changes stands an edit, which moves nothing.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without thread, compiler, watcher or timer. It waits only until the clock has left the millisecond of the last revision.
 */
export async function test_only_a_change_of_the_members_moves_the_watch_revision(): Promise<void> {
  const applied: (number | undefined)[] = [];
  const { port, tell } = openWatchWorker({
    refresh: (_notify, _files, _mode, since) => void applied.push(since),
  });
  const edit = { kind: "compiler", path: "/project/main.ts" } as const;
  let id = 0;
  const readSince = async (revision: number): Promise<number> => {
    port.ask({
      expectedMembershipRevision: revision,
      id: ++id,
      method: "refresh",
      notify: true,
      programFiles: [],
    });
    await nextTurn();
    const [since, ...rest] = applied.splice(0);
    assert.deepEqual(rest, []);
    assert.ok(since !== undefined, `revision ${revision} is the current one`);
    return since;
  };
  let last = await readSince(0);
  const ledger = new TestFailureLedger();
  for (const [name, revision, move] of [
    ["config", 1, () => tell.onInputChange({ kind: "config" })],
    [
      "invalidation",
      2,
      () => tell.onInputChange({ invalidate: true, kind: "compiler" }),
    ],
    ["topology", 3, () => tell.onTopologyChange()],
  ] as const)
    await ledger.rowAsync(name, async () => {
      tell.onInputChange(edit);
      const kept = await readSince(revision - 1);
      assert.equal(kept, last, "an edit moves nothing");
      passClock(last);
      const moved = Date.now();
      port.posted.length = 0;
      move();
      assert.equal(
        (port.posted[0] as { membershipRevision?: number }).membershipRevision,
        revision,
      );
      last = await readSince(revision);
      assert.ok(last >= moved, "a build since then began after it");
    });
  ledger.throwIfFailed("a change moved the revision wrongly");
}
