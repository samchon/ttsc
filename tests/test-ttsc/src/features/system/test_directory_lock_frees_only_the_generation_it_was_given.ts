import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../../packages/ttsc/src/system/lock/LockFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that no late step of a former holder or of a slow recovery frees the
 * lock of a successor.
 *
 * Two processes can be late with the rename that frees a generation. If the
 * history gave that generation up while one of them was still on its way, its
 * rename would move the successor, and two builds would run at once.
 *
 * 1. Name another generation, or none, in the record of an ended owner: its pid
 *    then authorizes nothing. With the held generation it does. Looking writes
 *    nothing into the lock.
 * 2. Let one contender recover and take the lock. The recovery and the acquisition
 *    of a second one, and the late release of the first owner, change nothing.
 * 3. Let another process recover, take and collect the lock right before the
 *    rename of a recovery, and right before that of a release. The rename finds
 *    its place taken. Afterwards the history is empty.
 * 4. Let another process take the lock right before a recovery is recorded in it.
 *    The record goes into a successor at most, and leaves it again. It also
 *    leaves one that gave the lock back meanwhile, whose history then empties.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock works on real directories. The other process acts inside the file operation that the case names, through a second instance of the lock.
 * @evidence contracts/testing.md#independent-expectations The authored order fixes the only holder at each moment, and ESRCH establishes that the first owner ended.
 * @evidence contracts/testing.md#distinguishing-cases A record of another generation, one without any and one of the held generation separate the proof from the pid. A recovery and a release are late at each of the two places where they can be. A record that is looked for only in the held generation keeps the history of step 4 until this process ends.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder and starts no process.
 */
export function test_directory_lock_frees_only_the_generation_it_was_given(): void {
  const failures = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsc-lock-fence-");
  let count = 0;
  const open = (): string => path.join(root, `${count++}.lock`);
  failures.row("an owner that ended", () => fences(open()));
  for (const step of ["reclaim", "release"] as const)
    failures.row(`a late ${step}`, () => arrivesLate(open(), step));
  for (const followed of [false, true])
    failures.row(`a late record, followed: ${followed}`, () =>
      recordsLate(open(), followed),
    );
  failures.row("a late record in a successor that released", () =>
    recordsInHistory(open()),
  );
  failures.throwIfFailed("a late step reached a successor");
}

const { acquire, holder } = AuthoredLock;

function lockOf(directory: string, files?: LockFiles): DirectoryLock {
  return new DirectoryLock(directory, {
    label: "unit lock",
    system: files && { files },
  });
}

function fences(directory: string): void {
  const lock = lockOf(directory);
  assert.throws(() => process.kill(AuthoredLock.ABSENT_PID, 0), {
    code: "ESRCH",
  });
  const seed = acquire(lock);
  const other = (seed.generation.startsWith("0") ? "1" : "0").repeat(32);
  for (const generation of [other, undefined]) {
    AuthoredLock.rewriteOwner(lock, {
      generation,
      pid: AuthoredLock.ABSENT_PID,
    });
    assert.equal(holder(lock), seed.generation, `recorded: ${generation}`);
  }
  AuthoredLock.rewriteOwner(lock, { generation: seed.generation });
  for (const contender of [lock, lockOf(directory)]) {
    const seen = contender.inspect();
    assert.ok(seen.state === "abandoned", seen.state);
    assert.equal(seen.generation, seed.generation);
    assert.match(seen.reason, /^pid 2147483646 on .* is no longer running$/);
  }
  assert.deepEqual(fs.readdirSync(seed.directory).sort(), [
    "generation",
    "owner.json",
  ]);

  assert.equal(lock.reclaim(seed.generation), "retired");
  const first = acquire(lock);
  assert.equal(lock.reclaim(seed.generation), "changed");
  assert.equal(lock.acquire(), "held");
  assert.equal(lock.release(seed), false);
  assert.deepEqual([holder(lock), first.owns()], [first.generation, true]);
  assert.equal(seed.owns(), false);

  assert.equal(lock.release(first), true);
  assert.deepEqual(lock.inspect(), { state: "released" });
  assert.equal(lock.reclaim(seed.generation), "changed");
  assert.equal(lock.release(first), false);
  assert.equal(lock.reclaim("../first"), "changed");
  assert.deepEqual(fs.readdirSync(path.join(directory, "retired")), []);
}

/** Act once, right before the first rename that `due` selects. */
function before(due: (from: string, to: string) => boolean, act: () => void) {
  let acted = false;
  return {
    acted: () => acted,
    files: AuthoredLock.files({
      renameSync: (from, to) => {
        if (!acted && due(String(from), String(to))) {
          acted = true;
          act();
        }
        fs.renameSync(from, to);
      },
    }),
  };
}

function arrivesLate(directory: string, step: "reclaim" | "release"): void {
  const peer = lockOf(directory);
  const current = path.join(directory, "current");
  let successor: DirectoryLock.Lease | undefined;
  const interference = before(
    (from) => from === current,
    () => {
      assert.equal(peer.reclaim(generation), "retired");
      successor = acquire(peer);
      assert.equal(peer.collect(), "kept", "the late process still may act");
    },
  );
  const late = lockOf(directory, interference.files);
  const lease = step === "release" ? acquire(late) : undefined;
  const generation = lease?.generation ?? AuthoredLock.abandon(peer);
  if (lease === undefined) assert.equal(late.reclaim(generation), "changed");
  else assert.equal(late.release(lease), false);

  assert.equal(interference.acted(), true);
  assert.equal(holder(peer), successor!.generation);
  assert.equal(peer.collect(), "empty", "nobody is left to act");
  assert.equal(peer.release(successor!), true);
}

function recordsLate(directory: string, followed: boolean): void {
  const peer = lockOf(directory);
  const observers = path.join(directory, "current", "observers");
  const generation = AuthoredLock.abandon(peer);
  let successor: DirectoryLock.Lease | undefined;
  const interference = before(
    (_from, to) => path.dirname(to) === observers,
    () => {
      assert.equal(peer.reclaim(generation), "retired");
      successor = acquire(peer);
      // Somebody already looked at taking the successor's lock.
      if (followed) fs.mkdirSync(observers);
    },
  );
  const late = lockOf(directory, interference.files);
  assert.equal(late.reclaim(generation), "changed");

  assert.equal(interference.acted(), true);
  assert.equal(holder(peer), successor!.generation);
  assert.deepEqual(followed ? fs.readdirSync(observers) : [], []);
  assert.deepEqual(
    fs.readdirSync(directory).filter((name) => name.startsWith("observer")),
    [],
  );
  assert.equal(peer.release(successor!), true);
}

function recordsInHistory(directory: string): void {
  const peer = lockOf(directory);
  const observers = path.join(directory, "current", "observers");
  const retired = path.join(directory, "retired");
  const generation = AuthoredLock.abandon(peer);
  let successor: DirectoryLock.Lease | undefined;
  const late = lockOf(
    directory,
    AuthoredLock.files({
      renameSync: (from, to) => {
        if (path.dirname(String(to)) !== observers)
          return fs.renameSync(from, to);
        assert.equal(peer.reclaim(generation), "retired");
        successor = acquire(peer);
        fs.mkdirSync(observers);
        fs.renameSync(from, to);
        assert.equal(peer.release(successor), true);
      },
    }),
  );
  assert.equal(late.reclaim(generation), "changed");

  assert.deepEqual(fs.readdirSync(retired), [successor!.generation]);
  assert.equal(peer.collect(), "empty", "nobody is left to act");
  assert.deepEqual(fs.readdirSync(directory).sort(), [
    "protocol-v3",
    "retired",
  ]);
}
