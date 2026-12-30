import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LocalEntryTimes } from "../../../../../packages/ttsc/src/launcher/internal/watch/LocalEntryTimes";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

const DAY = 24 * 60 * 60 * 1_000;
/** What the clock of this computer shows when a case begins. */
const NOW = 100 * DAY;
/** How far the clock of a server that tells its time is behind. */
const BEHIND = 10_000;

/**
 * Verifies LocalEntryTimes answers a moment of this computer's clock for an
 * entry of a network drive, and the entry's own time for a local disk
 * (samchon/ttsc#3824, samchon/ttsc#4009).
 *
 * The server writes the times of its files. One whose clock is behind makes a
 * file that was just written look older than the build that never read it. A
 * watch that distrusts every time instead takes each file for an edit when it
 * sees it for the first time.
 *
 * 1. On a local disk each time stays, whatever the clock shows.
 * 2. On a drive a time counts from the moment it was first seen, and another time
 *    of the same entry from its own first moment. The times of a link and of
 *    what it leads to can alternate, and both keep their moment.
 * 3. A time that a day has passed since gives the end of that day, at once and
 *    also later.
 * 4. An entry without a time gets none.
 * 5. A directory of a local disk that leads to a server counts as one of a drive
 *    once a caller tells it, with everything below it and nothing beside it.
 * 6. The system is asked once for each drive.
 * 7. A server that tells its time moves each entry by the difference, but never
 *    past the moment it was first seen. A time of whole seconds gets two more.
 * 8. The server is asked again after a minute, and when this clock was set back.
 *    It is not asked for a local disk, for an entry older than a day, or again
 *    for each entry whose device told nothing. Such an entry keeps the rule of
 *    step 2.
 * 9. The same holds behind a link of a local disk.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual object answers supplied times, and the questions it puts to the system and to the server are counted.
 * @evidence contracts/testing.md#independent-expectations Both clocks and every time are literals, so each expected moment is known in advance. Only the device of an existing directory comes from the system.
 * @evidence contracts/testing.md#distinguishing-cases A server time returned as it is fails step 2, a memory of one time fails the alternating pair, and an entry counted as new at every look fails the second look. An object that never asks the server gives each entry of step 7 the present moment, and one that trusts its answer without a limit gives the newest one a moment to come.
 * @evidence contracts/testing.md#execution-ownership A source unit that writes no file and starts no timer or process.
 */
export function test_local_entry_times_answer_by_the_clock_of_this_computer(): void {
  const failures = new TestFailureLedger();
  // It exists, and nothing stands at the names the rows make up in it.
  const folder = process.cwd();
  const { dev } = fs.statSync(folder, { bigint: true });
  const file = path.join(folder, "no-main.ts");
  const open = (
    served: boolean,
    server?: { behind: number; device?: bigint },
  ) => {
    const asked: string[] = [];
    const clock = { now: NOW };
    const readings: number[] = [];
    const times = new LocalEntryTimes(
      (directory) => {
        asked.push(directory);
        return served;
      },
      () => clock.now,
      server &&
        (() => {
          readings.push(clock.now);
          const time = BigInt(clock.now - server.behind) * 1_000_000n;
          return new Map([[server.device ?? dev, time]]);
        }),
    );
    return { asked, clock, readings, times };
  };

  failures.row("1. a local disk", () => {
    const { readings, times } = open(false, { behind: BEHIND });
    for (const time of [NOW - 2 * DAY, NOW - 10, NOW + 10])
      assert.equal(times.changedAt(file, time), time);
    assert.deepEqual(readings, []);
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
    const other = path.join(folder, "no-peer.ts");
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

  failures.row("7. a server that tells its time", () => {
    const { clock, readings, times } = open(true, { behind: BEHIND });
    const standing = NOW - 59_999;
    assert.equal(times.changedAt(file, standing), standing + BEHIND);
    clock.now = NOW + 5;
    assert.equal(times.changedAt(file, standing), standing + BEHIND, "again");
    const written = clock.now - BEHIND + 1;
    assert.equal(times.changedAt(file, written), clock.now, "to come");
    assert.equal(
      times.changedAt(file, NOW - 60_000),
      NOW - 60_000 + BEHIND + 2_000,
      "whole seconds",
    );
    assert.deepEqual(readings, [NOW]);
  });

  failures.row("8. when the server is asked", () => {
    const server = { behind: BEHIND };
    const { clock, readings, times } = open(true, server);
    const time = NOW - 100_001;
    const look = (index: number) =>
      times.changedAt(path.join(folder, `no-${index}.ts`), time + index * 2);
    assert.equal(times.changedAt(file, NOW - 2 * DAY), NOW - DAY);
    assert.deepEqual(readings, [], "an old entry");
    assert.equal(look(0), time + BEHIND);
    server.behind = 2 * BEHIND;
    clock.now = NOW + 59_999;
    assert.equal(look(1), time + 2 + BEHIND, "within the minute");
    clock.now = NOW + 60_000;
    assert.equal(look(2), time + 4 + 2 * BEHIND, "after the minute");
    clock.now = NOW + 50_000;
    server.behind = BEHIND;
    assert.equal(look(3), time + 6 + BEHIND, "this clock was set back");
    assert.deepEqual(readings, [NOW, NOW + 60_000, NOW + 50_000]);

    const other = open(true, { behind: BEHIND, device: dev + 1n });
    for (const name of ["no-one.ts", "no-two.ts"])
      assert.equal(other.times.changedAt(path.join(folder, name), time), NOW);
    assert.deepEqual(other.readings, [NOW], "the clock of another device");
  });

  failures.row("9. a server behind a link", () => {
    const { times } = open(false, { behind: BEHIND });
    times.serves(folder);
    const time = NOW - 59_999;
    assert.equal(times.changedAt(file, time), time + BEHIND);
  });

  failures.throwIfFailed("an entry got a wrong moment");
}
