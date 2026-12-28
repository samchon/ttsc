import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a build lock is free only when no generation holds it, and abandoned
 * only when its owner is a process this host knows to have ended.
 *
 * A waiter that reads anything else as free builds beside a live holder. A
 * directory that vanished between two looks once became an abandoned lock of
 * infinite age, printed as `Infinitym NaNs old` (samchon/ttsc#421).
 *
 * 1. Require that the system knows no process of the pid that stands for an ended
 *    owner.
 * 2. Look at a key without a lock, and at one whose place holds only a lock
 *    without a version or of the second one (samchon/ttsc#3986): both are free,
 *    and what stands there is not touched.
 * 3. Look at a held lock without an owner, without one for two minutes, with a
 *    torn record, and with a live, an ended and a foreign owner.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped inspector reads real leases and directories; its whole state and the owner or reason it names are compared.
 * @evidence contracts/testing.md#independent-expectations Signal zero proves the pid absent apart from the inspector, and this process is alive. States and labels are literals.
 * @evidence contracts/testing.md#distinguishing-cases Neither age nor a torn record ends an owner. The ended pid is abandoned in this process table and active in another one, as is this process's own. An old form names a live owner and still holds nothing.
 * @evidence contracts/testing.md#execution-ownership A unit over private directories that releases its leases and starts no process. The silence of another process table belongs to test_inspectpluginbuildlock_keeps_other_host_owner_active.
 */
export function test_inspectpluginbuildlock_ends_only_an_owner_proven_dead(): void {
  assert.throws(() => process.kill(ABSENT_PID, 0), { code: "ESRCH" });
  const root = TestProject.tmpdir("ttsc-lock-observe-");
  const ledger = new TestFailureLedger();
  const owner = (pid: number): object => ({ hostname: os.hostname(), pid });
  const foreign = (pid: number): object => ({
    hostname: `${os.hostname()}-elsewhere`,
    pid,
    scope: "another container",
  });

  ledger.row("no lock", () =>
    assert.deepEqual(inspectPluginBuildLock(path.join(root, "missing.lock")), {
      state: "released",
    }),
  );
  ledger.row("the forms before 0.31", () => {
    const lock = path.join(root, "former.lock");
    const directories = [lock, path.join(`${lock}.v2`, "current")];
    for (const directory of directories) {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(
        path.join(directory, "owner.json"),
        JSON.stringify(owner(process.pid)),
      );
    }
    assert.deepEqual(inspectPluginBuildLock(lock), { state: "released" });
    for (const directory of directories)
      assert.deepEqual(fs.readdirSync(directory), ["owner.json"]);
    const names = fs.readdirSync(root);
    assert.deepEqual(names.filter((name) => name.startsWith("former")).sort(), [
      "former.lock",
      "former.lock.v2",
    ]);
  });

  const unconfirmed = /^lock generation with unconfirmed owner\.json$/;
  const rows: [
    name: string,
    record: object | string | undefined,
    old: boolean,
    state: "active" | "abandoned",
    label: RegExp,
  ][] = [
    ["no owner", undefined, false, "active", unconfirmed],
    ["no owner for two minutes", undefined, true, "active", unconfirmed],
    ["a torn record", "{not json", true, "active", unconfirmed],
    [
      "a live owner",
      owner(process.pid),
      false,
      "active",
      new RegExp(`pid ${process.pid} on `),
    ],
    [
      "an ended owner",
      owner(ABSENT_PID),
      false,
      "abandoned",
      new RegExp(`pid ${ABSENT_PID} on .+ is no longer running`),
    ],
    [
      "a foreign owner with the pid of a live process",
      foreign(process.pid),
      false,
      "active",
      /-elsewhere/,
    ],
    [
      "a foreign owner with an absent pid",
      foreign(ABSENT_PID),
      false,
      "active",
      /-elsewhere/,
    ],
  ];
  for (const [index, [name, record, old, state, label]] of rows.entries())
    ledger.row(name, () => {
      const lock = path.join(root, `${index}.lock`);
      const lease = acquirePluginBuildLock(lock);
      assert.ok(lease);
      const { generation } = lease;
      // Its own process leaves the lock, so only the record speaks for it.
      LockHolder.drop(`${lock}.v3`, generation);
      const current = path.join(`${lock}.v3`, "current");
      const file = path.join(current, "owner.json");
      if (record === undefined) fs.rmSync(file);
      else
        fs.writeFileSync(
          file,
          typeof record === "string"
            ? record
            : JSON.stringify({ ...record, generation }),
        );
      if (old) {
        const past = new Date(Date.now() - 120_000);
        fs.utimesSync(current, past, past);
      }
      const seen = inspectPluginBuildLock(lock);
      assert.ok(seen.state !== "released");
      assert.equal(seen.state, state);
      assert.match(seen.state === "active" ? seen.owner : seen.reason, label);
      assert.deepEqual(seen.fence, { generation });
      assert.equal(releasePluginBuildLock(lock, lease), true);
    });
  ledger.throwIfFailed("a lock was judged by something that proves nothing");
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
