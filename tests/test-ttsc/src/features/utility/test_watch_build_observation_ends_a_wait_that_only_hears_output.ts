import assert from "node:assert/strict";

import { WatchBuildObservation } from "../../../../utils/src/WatchBuildObservation";

/**
 * Verifies a wait ends although the watch keeps printing, and records what it
 * saw.
 *
 * A watch that opens and loses a directory in turn prints without end and never
 * builds. Such output once began the count of silent inspections again, so the
 * wait for the build held its whole run (samchon/ttsc#3717).
 *
 * 1. Print one line at each inspection. The third one ends the wait with the whole
 *    transcript.
 * 2. Start a build at the third inspection and end it at the sixth, with its
 *    marker split between two chunks and its line ended by a third one. Only
 *    the start and the whole marker begin the count again.
 * 3. Await the build that has ended.
 * 4. Read the records of each wait: its begin, each inspection, each chunk and its
 *    end.
 *
 * @evidence contracts/testing.md#behavioral-verification The observation that WatchSession uses receives chunks at known inspections. The case checks the error with its transcript, the number of inspections and the records.
 * @evidence contracts/testing.md#independent-expectations The limit is three inspections, so the case counts by hand at which one each wait ends. The byte counts are those of the authored lines, one of which holds a character of two bytes.
 * @evidence contracts/testing.md#distinguishing-cases Output alone, a start, a part of a marker, a whole marker and the end of its line each arrive at an inspection of their own. If output or the end of a counted line began the count again, the number of inspections would be larger.
 * @evidence contracts/testing.md#execution-ownership A source unit that calls the observation directly. It starts no process and writes no file.
 */
export async function test_watch_build_observation_ends_a_wait_that_only_hears_output(): Promise<void> {
  const records: object[] = [];
  const printing = new WatchBuildObservation("printing watch", 3, (entry) =>
    records.push(entry),
  );
  const line = "[ttsc:debug] watch opened é\n";
  await assert.rejects(
    printing.observe("idle", "printing watch did not rest", () => {
      printing.append(line, "stdout");
      return false;
    }),
    (error: Error) =>
      error.message === "printing watch did not rest" &&
      (error.cause as Error).message ===
        `printing watch started and ended no build in 3 inspections:\n${line.repeat(3)}`,
  );
  const wait = { awaited: "idle", builds: 0, starts: 0 };
  const chunk = { stream: "stdout", text: line };
  assert.deepEqual(records, [
    { ...wait, wait: "begun", silent: 0, bytes: 0 },
    chunk,
    { ...wait, wait: "unmet", silent: 1, bytes: 29 },
    chunk,
    { ...wait, wait: "unmet", silent: 2, bytes: 58 },
    chunk,
    { ...wait, wait: "unmet", silent: 3, bytes: 87 },
    { ...wait, wait: "failed", silent: 3, bytes: 87 },
  ]);

  const built: object[] = [];
  const building = new WatchBuildObservation("building watch", 3, (entry) =>
    built.push(entry),
  );
  const chunks = new Map([
    [3, "[ttsc] rebuilding at last\n"],
    [5, "[ttsc] watch build com"],
    [6, "plete"],
    [7, "\n"],
  ]);
  let inspections = 0;
  await assert.rejects(
    building.observe("idle", "building watch did not rest", () => {
      const text = chunks.get(++inspections);
      if (text !== undefined) building.append(text, "stdout");
      return false;
    }),
    /building watch did not rest/,
  );
  assert.equal(inspections, 9);
  assert.equal(building.completed(), 1);
  assert.equal(building.hasPendingBuild(), false);
  assert.deepEqual(
    built.flatMap((entry) =>
      "silent" in entry && "wait" in entry && entry.wait === "unmet"
        ? [entry.silent]
        : [],
    ),
    [1, 2, 0, 1, 2, 0, 1, 2, 3],
  );

  built.length = 0;
  await building.waitForBuilds(1);
  const ended = { awaited: 1, builds: 1, starts: 1, silent: 0, bytes: 54 };
  assert.deepEqual(built, [
    { ...ended, wait: "begun" },
    { ...ended, wait: "met" },
  ]);
}
