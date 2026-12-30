import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies the owner of a lease from another process table ends only by silence
 * this process watched itself (samchon/ttsc#2245).
 *
 * A pid can be probed only where it was given, so a holder in another container
 * stays active although no process here has its pid. Without another end, a
 * killed one would hold a shared key for good.
 *
 * 1. Require that the system knows no process of the recorded pid.
 * 2. Name it in another process table in real leases and drive the watching clock:
 *    two silent minutes end the owner and free the key, while a sign, a
 *    sleeping or hasty waiter and an unsigned holder's recent or vanished
 *    record keep it.
 * 3. Add fresh diagnostics to an old unsigned lease, then age the diagnostics.
 *    Each decision must follow the most recent trace (#3460).
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped lock runs over real leases; the states and the freed key are observed.
 * @evidence contracts/testing.md#independent-expectations Signal zero proves the pid absent apart from the lock, and the documented two minutes and one hour give each state by hand.
 * @evidence contracts/testing.md#distinguishing-cases The rows vary signs, polling gaps and ages around an hour. A single unsigned generation changes status in both directions without a new holder sign.
 * @evidence contracts/testing.md#execution-ownership A unit over leases of its own in a private directory; the watching clock is a parameter, so no wait is real, and it starts no process.
 */
export const test_inspectpluginbuildlock_keeps_other_host_owner_active = () => {
  const absentPid = AuthoredLock.ABSENT_PID;
  assert.throws(
    () => process.kill(absentPid, 0),
    (error: unknown) =>
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === "ESRCH",
    "the selected PID must independently be absent on this host",
  );
  const root = TestProject.tmpdir("ttsc-lock-observe-");

  /** A real lease whose record names a process of another container. */
  const foreign = (name: string) => {
    let now = 0;
    const lock = pluginBuildLock(path.join(root, name), undefined, {
      now: () => now,
    });
    const lease = AuthoredLock.acquire(lock);
    AuthoredLock.rewriteOwner(lock, {
      pid: absentPid,
      scope: "another container",
    });
    return {
      lock,
      lease,
      record: path.join(lease.directory, "owner.json"),
      signs: path.join(lock.directory, `holder-${lease.generation}`),
      /** The state after `looks` more observations, `gap` ms apart. */
      watch: (looks: number, gap = 1_000): string => {
        let state = "";
        for (let look = 0; look < looks; look++) {
          now += gap;
          state = lock.inspect().state;
        }
        return state;
      },
    };
  };

  // The holder's signs are watched for two minutes, and each change starts the
  // watch anew. The first look only learns the last sign.
  const silent = foreign("silent");
  assert.equal(silent.watch(120), "active");
  const sign = new Date(Date.now() - 60_000);
  fs.utimesSync(silent.signs, sign, sign);
  assert.equal(silent.watch(120), "active", "a sign keeps the holder");
  assert.equal(silent.watch(1), "abandoned");
  assert.equal(silent.lock.reclaim(silent.lease.generation), "retired");
  assert.equal(fs.existsSync(silent.signs), false);
  const successor = AuthoredLock.acquire(silent.lock);
  assert.equal(silent.lock.release(silent.lease), false);
  assert.equal(silent.lock.release(successor), true);

  // A waiter that slept saw nothing of the time between.
  const slept = foreign("slept");
  assert.equal(slept.watch(60, 60 * 60 * 1_000), "active");
  assert.equal(slept.lock.release(slept.lease), true);

  // One that looks often saw no more time than passed.
  const hasty = foreign("hasty");
  assert.equal(hasty.watch(200, 100), "active");
  assert.equal(hasty.lock.release(hasty.lease), true);

  // A holder without signs, such as an earlier version, is left alone for an
  // hour after its last trace, however long this process watches. An empty file
  // promises no signs either.
  for (const [name, minutes, state, empty] of [
    ["recent", 50, "active", false],
    ["recent-empty", 50, "active", true],
    ["old", 70, "abandoned", false],
  ] as const) {
    const unsigned = foreign(`unsigned-${name}`);
    LockHolder.drop(unsigned.lock.directory, unsigned.lease.generation);
    if (empty) fs.writeFileSync(unsigned.signs, "");
    const written = new Date(Date.now() - minutes * 60 * 1_000);
    fs.utimesSync(unsigned.record, written, written);
    assert.equal(unsigned.watch(200), state, name);
    assert.deepEqual(
      fs
        .readdirSync(unsigned.lock.directory)
        .filter((file) => /^clock/.test(file)),
      [],
    );
    assert.equal(unsigned.lock.release(unsigned.lease), true);
  }

  const writing = foreign("writing");
  LockHolder.drop(writing.lock.directory, writing.lease.generation);
  fs.writeFileSync(writing.signs, "");
  const old = new Date(Date.now() - 70 * 60_000);
  fs.utimesSync(writing.record, old, old);
  assert.equal(writing.watch(2), "abandoned");
  const capture = path.join(writing.lease.directory, "go-build-output");
  fs.mkdirSync(capture, { recursive: true });
  const output = path.join(capture, "stderr");
  fs.writeFileSync(output, "building");
  assert.equal(
    writing.watch(1, 0),
    "active",
    "fresh diagnostics must keep the holder",
  );
  fs.utimesSync(output, old, old);
  assert.equal(
    writing.watch(1, 5_000),
    "abandoned",
    "an earlier decision to wait must expire",
  );
  assert.equal(writing.lock.release(writing.lease), true);

  // A holder whose records vanish during the look left no trace to date.
  const missing = path.join(root, "vanished", "owner.json");
  const vanished = (now: number) =>
    LockHolder.ended({
      lockDir: root,
      generation: "vanished",
      owner: {
        hostname: os.hostname(),
        pid: absentPid,
        scope: "another container",
      },
      traces: [missing],
      now,
    });
  assert.equal(vanished(0), undefined);
  assert.equal(vanished(1_000), undefined);
  fs.mkdirSync(path.dirname(missing));
  fs.writeFileSync(missing, "{}");
  fs.utimesSync(missing, old, old);
  assert.ok(vanished(6_000), "a missing trace must be checked again");
  LockHolder.drop(root, "vanished");
};
