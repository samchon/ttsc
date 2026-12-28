import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DependencyBuildLockProtocol } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildLockProtocol";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { inspectDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/inspectDependencyBuildLock";
import { reclaimDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/reclaimDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a dependency lock keeps only the tombstones someone can still use.
 *
 * Every tombstone is produced by a real acquisition and retirement, with its
 * holder and observer records rewritten to name an absent pid, this live
 * process or another host. A later release must collect exactly the tombstones
 * whose holder and recorded observers are provably gone, or a month old on
 * another host (samchon/ttsc#2245), or emptied by a machine crash
 * (samchon/ttsc#2297), keep the rest, and leave aliases and unknown entries
 * alone.
 *
 * 1. Retire generations whose holder or observers are gone, alive, remote,
 *    unreadable or mismatched, plus an aliasing and a leftover collected
 *    entry.
 * 2. Observe a dead holder through the inspector, which must record this process
 *    as an observer before it hands out the fence.
 * 3. Release a fresh lease and require the collection verdict of every entry.
 * 4. Repeat runs and require that history stays at what live fences guard.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual acquire, inspect, reclaim, release and retire operations produce and collect the tombstones; the verdict is read from the native directory listing.
 * @evidence contracts/testing.md#independent-expectations The ESRCH of a pid no system gives establishes absence and this process establishes liveness independently of the collector; each expected verdict follows from those records, not from the collector's code.
 * @evidence contracts/testing.md#distinguishing-cases Gone and live holders, gone, live and unreadable observers, a file where an observer or all of them belong, a remote host and a live holder on both sides of a month, emptied and malformed holder records, a holder record naming another generation, a released lease with and without a live observer, an alias to an outside directory, a leftover collected entry and an unknown name each take a different branch of the proof.
 * @evidence contracts/testing.md#execution-ownership This source unit drives authored lock owners on a private TestProject root and starts no process.
 */
export function test_dependency_lock_release_collects_tombstones_nobody_can_use(): void {
  const root = TestProject.tmpdir("ttsc-dependency-lock-collect-");
  const lock = path.join(root, "entry.lock");
  const retired = path.join(lock, "retired");
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep"), "keep\n");
  const deadPid = ABSENT_PID;
  assert.throws(() => process.kill(deadPid, 0), { code: "ESRCH" });
  const live = { hostname: os.hostname(), pid: process.pid };
  const dead = { hostname: os.hostname(), pid: deadPid };
  const remote = { hostname: `${os.hostname()}-elsewhere`, pid: deadPid };

  const current = path.join(lock, "current");
  const record = (directory: string, value: unknown): void => {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, "owner.json"),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  /** Acquire, rewrite the held generation's records, then retire it. */
  const tombstone = (
    holder: { hostname: string; pid: number } | string,
    observers: readonly unknown[],
    holderGeneration?: string,
    days = 0,
  ): string => {
    const lease = acquireDependencyBuildLock(lock);
    assert.ok(lease, "fixture failed to acquire a generation");
    record(
      current,
      typeof holder === "string"
        ? holder
        : { ...holder, generation: holderGeneration ?? lease.generation },
    );
    const written = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    fs.utimesSync(path.join(current, "owner.json"), written, written);
    observers.forEach((observer, index) =>
      record(path.join(current, "observers", `fixture-${index}`), observer),
    );
    assert.equal(
      DependencyBuildLockProtocol.retireDependencyBuildLock(
        lock,
        lease.generation,
      ),
      true,
    );
    return lease.generation;
  };

  const cases: [name: string, generation: string, kept: boolean][] = [
    ["gone holder without observers", tombstone(dead, []), false],
    ["gone holder and gone observer", tombstone(dead, [dead]), false],
    ["live holder", tombstone(live, []), true],
    // Age counts only for a holder this host cannot ask.
    ["remote holder", tombstone(remote, [], undefined, 29), true],
    ["month-old remote holder", tombstone(remote, [], undefined, 31), false],
    ["month-old live holder", tombstone(live, [], undefined, 31), true],
    ["live observer", tombstone(dead, [dead, live]), true],
    ["unreadable observer", tombstone(dead, ["{"]), true],
    // A machine crash empties records, and ends the processes they name.
    ["emptied observers", tombstone(dead, ["", "\0\0"]), false],
    ["emptied holder", tombstone("\0\0", []), false],
    ["emptied holder and live observer", tombstone("", [live]), true],
    ["malformed holder", tombstone("{", []), true],
    ["holder without a process", tombstone('{"hostname":"x"}', []), true],
    [
      "holder record of another generation",
      tombstone(dead, [], "0".repeat(32)),
      true,
    ],
  ];

  // Another writer's file says nothing about who still observes.
  for (const [name, observers, file] of [
    ["file for all observers", [], "observers"],
    ["file for one observer", [dead], path.join("observers", "note")],
  ] as const) {
    const generation = tombstone(dead, observers);
    fs.writeFileSync(path.join(retired, generation, file), "note\n");
    cases.push([name, generation, true]);
  }

  // A process killed during its release leaves its signs of life, too.
  const signs = path.join(lock, `holder-${cases[0]![1]}`);
  fs.writeFileSync(signs, "signs\n");

  // A released lease spends its own fence, unless an observer recorded itself.
  const spent = acquireDependencyBuildLock(lock);
  assert.ok(spent);
  assert.equal(releaseDependencyBuildLock(lock, spent), true);
  cases.push(["own released generation", spent.generation, false]);
  const watched = acquireDependencyBuildLock(lock);
  assert.ok(watched);
  record(path.join(current, "observers", "fixture-live"), live);
  assert.equal(releaseDependencyBuildLock(lock, watched), true);
  cases.push(["own generation with a live observer", watched.generation, true]);

  // The inspector records this process before handing out an abandoned fence.
  const seed = acquireDependencyBuildLock(lock);
  assert.ok(seed);
  record(current, { ...dead, generation: seed.generation });
  assert.equal(
    DependencyBuildLockProtocol.registerObserver(lock, "f".repeat(32)),
    false,
    "a record that misses its generation never authorizes the fence",
  );
  const observed = inspectDependencyBuildLock(lock, Date.now());
  assert.deepEqual(observed.state === "abandoned" && observed.fence, seed);
  assert.deepEqual(inspectDependencyBuildLock(lock, Date.now()), observed);
  const registered = fs
    .readdirSync(path.join(current, "observers"))
    .map((name) =>
      DependencyBuildLockProtocol.readOwner(
        path.join(current, "observers", name),
      ),
    )
    .filter((owner) => owner?.pid === process.pid);
  assert.equal(registered.length, 1, "one record per module and generation");
  assert.equal(reclaimDependencyBuildLock(lock, seed), true);
  cases.push([
    "generation this process observed abandoned",
    seed.generation,
    true,
  ]);

  const alias = "a".repeat(32);
  fs.symlinkSync(
    outside,
    path.join(retired, alias),
    process.platform === "win32" ? "junction" : "dir",
  );
  const leftover = path.join(retired, `${"b".repeat(32)}.collected`);
  fs.mkdirSync(leftover);
  fs.writeFileSync(path.join(leftover, "owner.json"), "{}");
  const unknown = path.join(retired, "notes");
  fs.mkdirSync(unknown);

  const trigger = acquireDependencyBuildLock(lock);
  assert.ok(trigger);
  assert.equal(releaseDependencyBuildLock(lock, trigger), true);

  const failures: Error[] = [];
  const check = (name: string, action: () => void): void => {
    try {
      action();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  for (const [name, generation, kept] of cases)
    check(name, () =>
      assert.equal(fs.existsSync(path.join(retired, generation)), kept),
    );
  check("signs of a collected holder removed", () =>
    assert.equal(fs.existsSync(signs), false),
  );
  check("alias kept and its target untouched", () => {
    assert.equal(
      fs.lstatSync(path.join(retired, alias)).isSymbolicLink(),
      true,
    );
    assert.equal(fs.readFileSync(path.join(outside, "keep"), "utf8"), "keep\n");
  });
  check("leftover collected entry removed", () =>
    assert.equal(fs.existsSync(leftover), false),
  );
  check("unknown entry kept", () => assert.equal(fs.existsSync(unknown), true));
  check("trigger collected its own generation", () =>
    assert.equal(fs.existsSync(path.join(retired, trigger.generation)), false),
  );

  // Repeated runs keep history at what live fences guard.
  check("history stays bounded across runs", () => {
    const before = fs.readdirSync(retired).length;
    for (let run = 0; run < 5; run++) {
      const lease = acquireDependencyBuildLock(lock);
      assert.ok(lease);
      assert.equal(releaseDependencyBuildLock(lock, lease), true);
    }
    assert.equal(fs.readdirSync(retired).length, before);
    assert.deepEqual(fs.readdirSync(lock), ["retired"]);
  });
  if (failures.length !== 0)
    throw new AggregateError(failures, "tombstone collection verdicts failed");
}

/** A pid no system gives to a process. */
const ABSENT_PID = 2_147_483_646;
