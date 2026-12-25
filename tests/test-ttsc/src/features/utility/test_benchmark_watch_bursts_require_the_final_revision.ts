import assert from "node:assert/strict";

import { TtscBenchmarkWatchBurst as Burst } from "../../../../../benchmarks/performance/src/TtscBenchmarkWatchBurst.ts";
import { TtscBenchmarkWatchReports as Reports } from "../../../../../benchmarks/performance/src/TtscBenchmarkWatchReports.ts";

/**
 * Verifies the watch benchmark times the last complete revision of a burst.
 *
 * 1. Schedule ten files on a clock that advances during each write.
 * 2. Rewrite the whole population three times with no intervening pause.
 * 3. Deliver partial, stale and complete reports around a settlement receipt.
 * 4. Repair every file and reject an unrelated compiler error.
 *
 * @evidence contracts/testing.md#behavioral-verification The benchmark scheduler calls a supplied writer. Its stdout reader consumes split markers and checks the last build against the revisions requested.
 * @evidence contracts/testing.md#independent-expectations The ten deadlines, file order, report times and desired diagnostic keys are literal values.
 * @evidence contracts/testing.md#distinguishing-cases A slow write consumes part of the interval. A stale revision has the right error count. A partial report and a clean report together cannot stand for a full revision.
 * @evidence contracts/testing.md#execution-ownership In-memory writes, time and output chunks belong to the unit. No compiler, timer or child process runs.
 */
export async function test_benchmark_watch_bursts_require_the_final_revision(): Promise<void> {
  const plan = Burst.plan(656);
  assert.deepEqual(plan, [
    { files: 10, interval: 250, passes: 1 },
    { files: 100, interval: 0, passes: 1 },
    { files: 656, interval: 0, passes: 1 },
    { files: 656, interval: 0, passes: 3 },
  ]);
  let clock = 0;
  const writes: number[] = [];
  const times = await Burst.send(
    plan[0]!,
    (file) => {
      writes.push(file);
      clock += 30;
    },
    () => clock,
    async (ms) => {
      clock += ms;
    },
  );
  assert.deepEqual(writes, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(
    times,
    [0, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2250],
  );
  writes.length = 0;
  await Burst.send(
    plan[3]!,
    (file, pass) => writes.push(pass * 656 + file),
    () => clock,
    async () => assert.fail("paused during a burst"),
  );
  assert.equal(writes.length, 1968);
  assert.ok(writes.every((value, index) => value === index));

  const reports = new Reports();
  const failed = "[ttsc] watch build failed\n";
  const clean = "[ttsc] watch build complete\n";
  const one = 'a.ts(1,1): error TS2322: expected "ttsc-burst-2-0"\n';
  const two = 'b.ts(2,1): error TS2322: expected "ttsc-burst-2-1"\n';
  const wanted = ["ttsc-burst-2-0", "ttsc-burst-2-1"];
  reports.receive(clean + one + failed.slice(0, 10), 40);
  assert.equal(reports.drained(2), false);
  reports.receive(failed.slice(10), 80);
  assert.equal(reports.drained(2), true);
  assert.throws(() => reports.verify(wanted));
  reports.receive(one + two.replace("2-1", "1-1") + failed, 120);
  assert.throws(() => reports.verify(wanted));
  reports.receive(one + two + failed, 160);
  reports.verify(wanted);
  assert.equal(reports.first, 40);
  assert.equal(reports.last, 160);
  assert.equal(reports.seen.get("ttsc-burst-2-0"), 80);
  assert.equal(reports.seen.get("ttsc-burst-2-1"), 160);
  reports.receive(clean, 200);
  reports.verify([]);
  assert.throws(() => reports.verify(wanted));
  reports.receive(one + two + "error TS2304: missing\n" + failed, 240);
  assert.throws(() => reports.verify(wanted));
}
