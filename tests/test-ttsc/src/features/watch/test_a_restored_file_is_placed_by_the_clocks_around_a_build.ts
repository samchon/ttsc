import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { passClock } from "../../../../utils/src/internal/passClock";
import { openWatchClient } from "../../internal/authorWatchChannel";

/**
 * Verifies a file restored around a build asks for one more build exactly where
 * the build may have read what stood between.
 *
 * The notification of an edit can come after the build, and a server can stamp
 * its files by a clock of its own (samchon/ttsc#3824).
 *
 * 1. End a build. Restore a file just after its end, and one long after.
 * 2. Restore files on a server whose clock is behind or ahead: only one that was
 *    seen before the build, or that both clocks put long after it, asks for
 *    none.
 * 3. Begin a build that may only repeat a result, and one that surely reads. The
 *    first keeps the start of the build that read (samchon/ttsc#2924).
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client decides each restored file, and the case reads the builds it asks for and the start it reports.
 * @evidence contracts/testing.md#independent-expectations Each authored time lies a chosen distance from the build, which fixes whether that build can have read the file before.
 * @evidence contracts/testing.md#distinguishing-cases Just after and long after the end, a clock behind and one ahead, and a build that may repeat beside one that reads.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without thread, compiler, watcher or timer. It waits only until the clock has left the millisecond of the end.
 */
export async function test_a_restored_file_is_placed_by_the_clocks_around_a_build(): Promise<void> {
  const requested: (string | undefined)[] = [];
  const { topology, worker } = openWatchClient({
    onInputChange: (change) => requested.push(change.path),
  });
  const reportedStart = async (): Promise<number> => {
    const told = topology.refresh(true, ["a.ts"]);
    const request = worker.posted.at(-1);
    worker.accept();
    await told;
    assert.ok(request?.method === "refresh" && request.startedAt !== undefined);
    return request.startedAt;
  };
  topology.beginBuild();
  const startedAt = await reportedStart();
  topology.endBuild();
  const ended = Date.now();

  const ledger = new TestFailureLedger();
  for (const [name, changedAt, seenAt, asks] of [
    ["late.ts", ended + 60_000, undefined, false],
    ["soon.ts", ended + 100, undefined, true],
    ["behind.ts", startedAt - 10_000, ended + 100, true],
    ["ahead.ts", ended + 60_000, ended + 100, true],
    ["known.ts", ended + 100, startedAt - 10_000, false],
    ["later.ts", ended + 60_000, ended + 70_000, false],
  ] as const)
    ledger.row(name, () => {
      worker.tell({
        change: { kind: "compiler", path: name },
        changedAt,
        event: "rewrite",
        ...(seenAt === undefined ? {} : { seenAt }),
      });
      assert.deepEqual(requested.splice(0), asks ? [name] : []);
    });

  // A build that may only repeat a result is no read. A file time can lag the
  // clock by 100 ms, so this one can lie after the last read. A time of whole
  // seconds is taken for a coarser one, which this fraction rules out.
  const restored = startedAt - 99.5;
  passClock(ended);
  for (const [name, mayRepeat] of [
    ["repeated.ts", true],
    ["read.ts", false],
  ] as const)
    await ledger.rowAsync(name, async () => {
      topology.beginBuild(mayRepeat);
      assert.equal((await reportedStart()) === startedAt, mayRepeat);
      worker.tell({
        change: { kind: "compiler", path: name },
        changedAt: restored,
        event: "rewrite",
      });
      assert.deepEqual(requested.splice(0), mayRepeat ? [name] : []);
    });
  ledger.throwIfFailed("a restored file was placed wrongly");
}
