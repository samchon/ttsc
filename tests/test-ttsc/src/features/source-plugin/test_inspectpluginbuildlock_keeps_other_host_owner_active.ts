import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { reclaimPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/reclaimPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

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
 * @evidence contracts/testing.md#behavioral-verification The shipped inspector, reclaim and release run over real leases; the states and the freed key are observed.
 * @evidence contracts/testing.md#independent-expectations Signal zero proves the pid absent apart from the inspector, and the documented two minutes and one hour give each state by hand.
 * @evidence contracts/testing.md#distinguishing-cases The rows vary signs, polling gaps and ages around an hour. A single unsigned generation changes status in both directions without a new holder sign.
 * @evidence contracts/testing.md#execution-ownership A unit over leases of its own in a private directory; the watching clock is a parameter, so no wait is real, and it starts no process.
 */
export const test_inspectpluginbuildlock_keeps_other_host_owner_active = () => {
  const absentPid = 2_147_483_646;
  assert.throws(
    () => process.kill(absentPid, 0),
    (error: unknown) =>
      error instanceof Error &&
      (error as NodeJS.ErrnoException).code === "ESRCH",
    "the selected PID must independently be absent on this host",
  );
  const root = TestProject.tmpdir("ttsc-lock-observe-");

  /** A real v3 lease whose record names a process of another container. */
  const foreign = (name: string) => {
    const lock = path.join(root, `${name}.lock`);
    const lease = acquirePluginBuildLock(lock);
    assert.ok(lease);
    const protocol = `${lock}.v3`;
    const record = path.join(protocol, "current", "owner.json");
    fs.writeFileSync(
      record,
      JSON.stringify({
        ...(JSON.parse(fs.readFileSync(record, "utf8")) as object),
        pid: absentPid,
        scope: "another container",
      }),
    );
    let now = 0;
    return {
      lock,
      lease,
      record,
      protocol,
      signs: path.join(protocol, `holder-${lease.generation}`),
      /** The state after `looks` more observations, `gap` ms apart. */
      watch: (looks: number, gap = 1_000): string => {
        let state = "";
        for (let look = 0; look < looks; look++)
          state = inspectPluginBuildLock(lock, false, (now += gap)).state;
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
  assert.equal(
    reclaimPluginBuildLock(silent.lock, {
      protocol: "v3",
      generation: silent.lease.generation,
    }),
    true,
  );
  assert.equal(fs.existsSync(silent.signs), false);
  const successor = acquirePluginBuildLock(silent.lock);
  assert.ok(successor, "the key is free again");
  assert.equal(releasePluginBuildLock(silent.lock, silent.lease), false);
  assert.equal(releasePluginBuildLock(silent.lock, successor), true);

  // A waiter that slept saw nothing of the time between.
  const slept = foreign("slept");
  assert.equal(slept.watch(60, 60 * 60 * 1_000), "active");
  assert.equal(releasePluginBuildLock(slept.lock, slept.lease), true);

  // One that looks often saw no more time than passed.
  const hasty = foreign("hasty");
  assert.equal(hasty.watch(200, 100), "active");
  assert.equal(releasePluginBuildLock(hasty.lock, hasty.lease), true);

  // A holder without signs, such as an earlier version, is left alone for an
  // hour after its last trace, however long this process watches. An empty file
  // promises no signs either.
  for (const [name, minutes, state, empty] of [
    ["recent", 50, "active", false],
    ["recent-empty", 50, "active", true],
    ["old", 70, "abandoned", false],
  ] as const) {
    const unsigned = foreign(`unsigned-${name}`);
    LockHolder.drop(unsigned.protocol, unsigned.lease.generation);
    if (empty) fs.writeFileSync(unsigned.signs, "");
    const written = new Date(Date.now() - minutes * 60 * 1_000);
    fs.utimesSync(unsigned.record, written, written);
    assert.equal(unsigned.watch(200), state, name);
    assert.deepEqual(
      fs.readdirSync(unsigned.protocol).filter((file) => /^clock/.test(file)),
      [],
    );
    assert.equal(releasePluginBuildLock(unsigned.lock, unsigned.lease), true);
  }

  const writing = foreign("writing");
  LockHolder.drop(writing.protocol, writing.lease.generation);
  fs.writeFileSync(writing.signs, "");
  const old = new Date(Date.now() - 70 * 60_000);
  fs.utimesSync(writing.record, old, old);
  assert.equal(writing.watch(2), "abandoned");
  const capture = path.join(path.dirname(writing.record), "go-build-output");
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
  assert.equal(releasePluginBuildLock(writing.lock, writing.lease), true);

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
