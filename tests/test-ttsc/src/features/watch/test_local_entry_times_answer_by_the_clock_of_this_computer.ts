import assert from "node:assert/strict";
import path from "node:path";

import { LocalEntryTimes } from "../../../../../packages/ttsc/src/launcher/internal/watch/LocalEntryTimes";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

const DAY = 24 * 60 * 60 * 1_000;
/** What the clock of this computer shows when a case begins. */
const NOW = 100 * DAY;

/**
 * Verifies LocalEntryTimes answers a moment of this computer's clock for an
 * entry of a network drive, and the entry's own time for a local disk
 * (samchon/ttsc#3824).
 *
 * The server writes the times of its files. One whose clock is behind makes a
 * file that was just written look older than the build that never read it.
 *
 * 1. On a local disk each time stays, whatever the clock shows.
 * 2. On a drive a time counts from the moment it was first seen, and another time
 *    of the same entry from its own first moment. The times of a link and of what
 *    it leads to can alternate, and both keep their moment.
 * 3. A time that a day has passed since gives the end of that day, at once and
 *    also later.
 * 4. An entry without a time gets none.
 * 5. A directory of a local disk that leads to a server counts as one of a drive
 *    once a caller tells it, with everything below it and nothing beside it.
 * 6. The system is asked once for each drive.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual object answers supplied times, and the questions it puts to the system are counted.
 * @evidence contracts/testing.md#independent-expectations The clock and every time are literals, so each expected moment is known in advance.
 * @evidence contracts/testing.md#distinguishing-cases A server time returned as it is fails step 2, a memory of one time fails the alternating pair, and an entry counted as new at every look fails the second look.
 * @evidence contracts/testing.md#execution-ownership A source unit without a file, timer or process.
 */
export function test_local_entry_times_answer_by_the_clock_of_this_computer(): void {
  const failures = new TestFailureLedger();
  const folder = path.resolve("share");
  const file = path.join(folder, "main.ts");
  const open = (served: boolean) => {
    const asked: string[] = [];
    const clock = { now: NOW };
    const times = new LocalEntryTimes(
      (directory) => {
        asked.push(directory);
        return served;
      },
      () => clock.now,
    );
    return { asked, clock, times };
  };

  failures.row("1. a local disk", () => {
    const { times } = open(false);
    for (const time of [NOW - 2 * DAY, NOW - 10, NOW + 10])
      assert.equal(times.changedAt(file, time), time);
  });

  failures.row("2. a drive", () => {
    const { clock, times } = open(true);
    const link = NOW - 10_000;
    const target = NOW + 10_000;
    assert.equal(times.changedAt(file, link), NOW);
    clock.now = NOW + 1;
    assert.equal(times.changedAt(file, target), NOW + 1);
    clock.now = NOW + 2;
    for (const _ of [1, 2]) {
      assert.equal(times.changedAt(file, link), NOW);
      assert.equal(times.changedAt(file, target), NOW + 1);
    }
    assert.equal(times.changedAt(file, link + 1), NOW + 2);
    const other = path.join(folder, "peer.ts");
    assert.equal(times.changedAt(other, link), NOW + 2, "another entry");
  });

  failures.row("3. a day later", () => {
    const { clock, times } = open(true);
    const old = NOW - DAY;
    assert.equal(times.changedAt(file, old), NOW);
    clock.now = NOW + 5;
    assert.equal(times.changedAt(file, old), NOW, "an old entry looks new");
    assert.equal(times.changedAt(file, old + 6), NOW + 5, "within the day");
  });

  failures.row("4. no time", () => {
    for (const served of [false, true])
      assert.equal(open(served).times.changedAt(file, undefined), undefined);
  });

  failures.row("5. a link to a server", () => {
    const { times } = open(false);
    const time = NOW - 10_000;
    assert.equal(times.changedAt(file, time), time, "nobody told of it");
    times.serves(folder);
    assert.equal(times.changedAt(file, time), NOW);
    assert.equal(times.changedAt(folder, time), NOW);
    for (const beside of [path.dirname(folder), `${folder}d`])
      assert.equal(times.changedAt(beside, time), time, beside);
  });

  failures.row("6. one question", () => {
    for (const served of [false, true]) {
      const { asked, times } = open(served);
      times.serves(folder);
      for (const location of [file, folder, file])
        times.changedAt(location, NOW);
      assert.deepEqual(asked, [path.parse(folder).root]);
    }
  });

  failures.throwIfFailed("an entry got a wrong moment");
}
