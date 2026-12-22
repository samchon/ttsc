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
 * Verifies inspectPluginBuildLock keeps an owner from another host active.
 *
 * Negative twin of the dead-owner abandonment along the hostname axis: pid
 * liveness can only be probed on the local machine, so a lock owned by a
 * different host must stay `active` even when that pid identifies a process
 * locally (a shared cache on a network filesystem). Only silence this process
 * watched itself may end such an owner (samchon/ttsc#2245).
 *
 * 1. Write a lock directory whose `owner.json` names this process's PID on a
 *    hostname that is not this machine's, and require `active`.
 * 2. Independently require a native signal-zero probe to report ESRCH for a
 *    selected PID, then use it under the foreign hostname and require
 *    `active`.
 * 3. Name that same absent PID under this machine's own hostname and require
 *    `abandoned`.
 * 4. Name it in another process table of this host name in real v3 leases, and
 *    drive the watching clock: two silent minutes end the owner and free the
 *    key, while a sign, a sleeping or hasty waiter and an unsigned holder's
 *    recent or vanished record keep it.
 *
 * @evidence contracts/testing.md#behavioral-verification Authored inspectPluginBuildLock returns active and preserves the deliberately foreign hostname in its owner label, regardless of whether that numeric PID happens to identify a local process.
 * @evidence contracts/testing.md#independent-expectations Literal active and abandoned states follow the host-scoped ownership rule. A native process.kill signal-zero probe independently requires ESRCH for the selected PID before inspection, so the product result does not establish its own input premise.
 * @evidence contracts/testing.md#distinguishing-cases Foreign-host records use both this live process and the independently observed absent PID; the same absent PID under the local hostname is the positive abandonment control. The v3 rows differ in one sign, in the gap between looks and in the record's age around an hour.
 * @evidence contracts/testing.md#execution-ownership A unit test calling the plugin lock's owners directly on three legacy-layout lock directories and four leases of its own in a private temp directory; the watching clock is a parameter, so no wait is real, and it starts no process, build or host.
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
  const lockDir = path.join(root, "entry.lock");
  fs.mkdirSync(lockDir);
  fs.writeFileSync(
    path.join(lockDir, "owner.json"),
    `${JSON.stringify({
      hostname: `${os.hostname()}-elsewhere`,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    })}\n`,
    "utf8",
  );

  const observation = inspectPluginBuildLock(lockDir);

  assert.equal(observation.state, "active");
  const owner = observation.state === "active" ? observation.owner : "";
  assert.match(owner, /-elsewhere/);

  // The native probe established absence independently of the lock inspector.
  const deadElsewhere = path.join(root, "dead-elsewhere.lock");
  fs.mkdirSync(deadElsewhere);
  fs.writeFileSync(
    path.join(deadElsewhere, "owner.json"),
    `${JSON.stringify({
      hostname: `${os.hostname()}-elsewhere`,
      pid: absentPid,
      startedAt: new Date().toISOString(),
    })}\n`,
    "utf8",
  );
  assert.equal(inspectPluginBuildLock(deadElsewhere).state, "active");
  const sameHostDead = path.join(root, "dead-local.lock");
  fs.mkdirSync(sameHostDead);
  fs.writeFileSync(
    path.join(sameHostDead, "owner.json"),
    `${JSON.stringify({
      hostname: os.hostname(),
      pid: absentPid,
      startedAt: new Date().toISOString(),
    })}\n`,
    "utf8",
  );
  assert.equal(
    inspectPluginBuildLock(sameHostDead).state,
    "abandoned",
    "local ownership may use the independently observed absence",
  );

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

  // A holder whose records vanish during the look left no trace to date.
  for (let look = 0; look < 2; look++)
    assert.equal(
      LockHolder.ended({
        lockDir: root,
        generation: "vanished",
        owner: {
          hostname: os.hostname(),
          pid: absentPid,
          scope: "another container",
        },
        traces: [path.join(root, "vanished", "owner.json")],
        now: look * 1_000,
      }),
      undefined,
    );
};
