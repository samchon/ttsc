import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { inspectPluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/inspectPluginBuildLock";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a lock directory of the oldest protocol is free only when it is
 * gone, and abandoned only when its owner is a process this host knows to have
 * ended.
 *
 * A waiter that reads anything else as free builds beside a live holder. A
 * directory that vanished between two looks once became an abandoned lock of
 * infinite age, printed as `Infinitym NaNs old` (samchon/ttsc#421).
 *
 * 1. Require that the system knows no process of the pid that stands for an ended
 *    owner.
 * 2. Look at a lock that is missing, has no owner yet, has had none for two
 *    minutes, holds a torn record, and names a live, an ended and a foreign
 *    owner.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped inspector reads real lock directories; its whole state and the owner or reason it names are compared.
 * @evidence contracts/testing.md#independent-expectations Signal zero proves the pid absent apart from the inspector, and this process is alive. States and labels are literals.
 * @evidence contracts/testing.md#distinguishing-cases Neither age nor a torn record ends an owner. The ended pid is abandoned under this host's name and active under another's, as is this process's own.
 * @evidence contracts/testing.md#execution-ownership A unit over private directories that takes no lease and starts no process. Leases and other process tables belong to test_inspectpluginbuildlock_keeps_other_host_owner_active.
 */
export function test_inspectpluginbuildlock_ends_only_an_owner_proven_dead(): void {
  assert.throws(() => process.kill(ABSENT_PID, 0), { code: "ESRCH" });
  const root = TestProject.tmpdir("ttsc-lock-observe-");
  const owner = (pid: number, hostname: string = os.hostname()): string =>
    JSON.stringify({ hostname, pid, startedAt: new Date().toISOString() });
  const elsewhere = `${os.hostname()}-elsewhere`;
  const unconfirmed = /^legacy lock with unconfirmed owner\.json$/;
  const rows: [
    name: string,
    record: string | undefined,
    old: boolean,
    state: "active" | "abandoned",
    label: RegExp,
  ][] = [
    ["no owner yet", undefined, false, "active", unconfirmed],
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
      owner(process.pid, elsewhere),
      false,
      "active",
      /-elsewhere/,
    ],
    [
      "a foreign owner with an absent pid",
      owner(ABSENT_PID, elsewhere),
      false,
      "active",
      /-elsewhere/,
    ],
  ];
  assert.deepEqual(inspectPluginBuildLock(path.join(root, "missing.lock")), {
    state: "released",
  });
  const ledger = new TestFailureLedger();
  for (const [index, [name, record, old, state, label]] of rows.entries())
    ledger.row(name, () => {
      const lock = path.join(root, `${index}.lock`);
      fs.mkdirSync(lock);
      if (record !== undefined)
        fs.writeFileSync(path.join(lock, "owner.json"), record);
      if (old) {
        const past = new Date(Date.now() - 120_000);
        fs.utimesSync(lock, past, past);
      }
      const seen = inspectPluginBuildLock(lock);
      assert.equal(seen.state, state);
      assert.ok(seen.state !== "released");
      assert.match(seen.state === "active" ? seen.owner : seen.reason, label);
      assert.equal(seen.fence.protocol, "legacy");
      assert.match(seen.fence.generation, /^[0-9a-f]{32}$/);
    });
  ledger.throwIfFailed("a lock was judged by something that proves nothing");
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
