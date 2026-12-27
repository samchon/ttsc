import assert from "node:assert/strict";

import { TtscBenchmarkWatchBurst as Burst } from "../../../../../benchmarks/performance/src/TtscBenchmarkWatchBurst.ts";
import { TtscBenchmarkWatchReports as Reports } from "../../../../../benchmarks/performance/src/TtscBenchmarkWatchReports.ts";

/**
 * Verifies the watch benchmark times the last complete revision of a burst.
 *
 * 1. Schedule ten files on a clock that advances during each write.
 * 2. Rewrite the whole population three times with no intervening pause.
 * 3. Deliver partial, stale and complete reports around a settlement receipt.
 *    Reject marker text in diagnostics and renew after a newer build (#3173).
 * 4. Repair every file, reject unrelated errors and separate consecutive builds
 *    from one slow build using the received markers (#3204).
 *
 * @evidence contracts/testing.md#behavioral-verification The benchmark scheduler calls a supplied writer. Its stdout reader consumes split markers and checks the last build against the revisions requested.
 * @evidence contracts/testing.md#independent-expectations The ten deadlines, file order, report times, marker offsets and desired diagnostic keys are literal values.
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
  assert.throws(() => reports.verify([]), "accepted an empty transcript");
  reports.receive("a diagnostic ending in " + failed, 12);
  assert.equal(reports.count, 0);
  reports.receive(clean + one + failed.slice(0, 10), 40);
  assert.equal(reports.settlement(2, 1), "pending");
  reports.receive(failed.slice(10), 80);
  assert.equal(reports.settlement(2, 1), "idle");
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
  const latest = new Reports();
  latest.receive(clean + "[ttsc] rebuild", 320);
  assert.equal(latest.settlement(1, 0), "renew");
  latest.receive("ing at 12:34:56\r\n", 340);
  assert.equal(latest.settlement(1, 0), "renew");
  latest.receive(clean + clean, 360);
  assert.equal(latest.settlement(2, 1), "renew");
  assert.equal(latest.settlement(3, 3), "idle");
  for (const bad of [2, 3.5, NaN, Infinity, "3", undefined])
    assert.throws(() => latest.settlement(bad, 3), /build count/);
  latest.verify([]);

  latest.beginWave();
  latest.receive("[ttsc] rebuild", 401);
  latest.receive("ing at 01:00:00\n", 409);
  latest.receive(clean + "[ttsc] rebuilding at 01:00:01\n", 450);
  latest.receive(one + two + failed, 510);
  latest.verify(wanted);
  assert.equal(latest.endWave(400), "2 builds [9.0..50.0, 50.0..110.0] ms");
  latest.receive(clean, 520);
  latest.beginWave();
  assert.equal(latest.seen.size, 0);
  latest.receive("[ttsc] rebuilding at 01:00:02\n" + clean, 625);
  latest.verify([]);
  assert.equal(latest.endWave(550), "1 build [75.0..75.0] ms");
  latest.beginWave();
  latest.receive(clean, 710);
  assert.equal(latest.endWave(700), "1 build [?..10.0] ms");
  assert.throws(() => latest.endWave(700), /No builds/);
  const zero = new Reports();
  zero.beginWave();
  zero.receive("[ttsc] rebuilding at 00:00:00\n", 0);
  assert.equal(zero.settlement(0, 0), "renew");
  zero.receive(clean, 1);
  assert.equal(zero.endWave(0), "1 build [0.0..1.0] ms");
}
