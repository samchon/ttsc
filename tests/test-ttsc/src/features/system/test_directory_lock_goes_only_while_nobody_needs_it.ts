import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../../packages/ttsc/src/system/lock/LockFiles";
import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that the directory of a lock goes whole, and only while nobody holds
 * the lock or can still act on it.
 *
 * Each key of a cache has a lock of its own, so the locks of keys that are
 * never asked for again have to go. A directory removed under a build takes the
 * lock from it, and two builds then run at once.
 *
 * 1. Remove a free lock and one of a killed holder: nothing of them is left.
 * 2. Keep a lock that is held, whose history somebody can use, whose key is in
 *    use, or that is not there. A holder that stood still for forty days keeps
 *    its signs of life.
 * 3. Let a user come and go between the two checks, and let another process take
 *    the lock over from the removal. Both locks stay, and the second one stays
 *    held.
 * 4. Let a contender arrive right after the directory moved aside: it gets a lock
 *    of its own, which the removal does not touch.
 * 5. Refuse the move: the lock stays and is free.
 *
 * @evidence contracts/testing.md#behavioral-verification The production removal runs over real directories. The other process acts in the check or the operation that the case names.
 * @evidence contracts/testing.md#independent-expectations The case holds or frees each lock itself, so it knows who needs the directory.
 * @evidence contracts/testing.md#distinguishing-cases Four reasons to stay stand beside two locks that go. Another process acts before the second check, after it and after the move.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder and starts no process.
 */
export function test_directory_lock_goes_only_while_nobody_needs_it(): void {
  const root = TestProject.tmpdir("ttsc-lock-removal-");
  const failures = new TestFailureLedger();
  let count = 0;
  const row = (
    name: string,
    body: (directory: string, lock: DirectoryLock) => void,
  ): void =>
    failures.row(name, () => {
      const directory = path.join(root, `case-${count++}`, "entry.lock");
      fs.mkdirSync(path.dirname(directory));
      body(directory, lockOf(directory));
    });
  const siblings = (directory: string): string[] =>
    fs.readdirSync(path.dirname(directory));

  row("a free lock", (directory, lock) => {
    lock.release(acquire(lock));
    assert.equal(lock.remove(), true);
    assert.deepEqual(siblings(directory), []);
  });
  row("a killed holder", (directory, lock) => {
    AuthoredLock.abandon(lock);
    assert.equal(lock.remove(), true);
    assert.deepEqual(siblings(directory), []);
  });
  row("no lock", (directory, lock) => {
    assert.equal(lock.remove(), false);
    assert.deepEqual(siblings(directory), []);
  });
  row("a held lock", (directory, lock) => {
    const held = acquire(lock);
    const sign = path.join(directory, `holder-${held.generation}`);
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(sign, old, old);
    assert.equal(lock.remove(), false);
    assert.equal(holder(lock), held.generation);
    assert.equal(fs.existsSync(sign), true);
    assert.equal(lock.release(held), true);
  });
  row("a history in use", (directory, lock) => {
    const { generation } = acquire(lock);
    TestProject.writeFiles(path.join(directory, "current/observers/peer"), {
      "owner.json": JSON.stringify(ProcessIdentity.of()),
    });
    assert.equal(lock.release({ generation }), true);
    assert.equal(lock.remove(), false);
    assert.deepEqual(fs.readdirSync(path.join(directory, "retired")), [
      generation,
    ]);
  });
  row("a key in use", (directory, lock) => {
    lock.release(acquire(lock));
    assert.equal(
      lock.remove(() => false),
      false,
    );
    assert.deepEqual(siblings(directory), ["entry.lock"]);
  });

  row("a user that came and went", (directory, lock) => {
    lock.release(acquire(lock));
    let checks = 0;
    assert.equal(
      lock.remove(() => ++checks === 1),
      false,
    );
    assert.equal(checks, 2);
    assert.deepEqual(siblings(directory), ["entry.lock"]);
    assert.deepEqual(lock.inspect(), { state: "released" });
  });
  row("a removal that lost the lock", (directory, lock) => {
    lock.release(acquire(lock));
    const peer = lockOf(directory);
    let successor: DirectoryLock.Lease | undefined;
    let checks = 0;
    const removed = lock.remove(() => {
      if (++checks === 1) return true;
      const generation = holder(peer)!;
      assert.equal(peer.reclaim(generation), "retired");
      // This process still lives, so its own tombstone would stop the removal.
      const record = path.join(directory, "retired", generation, "owner.json");
      const owner = JSON.parse(fs.readFileSync(record, "utf8")) as object;
      fs.writeFileSync(
        record,
        JSON.stringify({ ...owner, pid: AuthoredLock.ABSENT_PID }),
      );
      successor = acquire(peer);
      return true;
    });
    assert.equal(removed, false);
    assert.equal(holder(peer), successor!.generation);
    assert.equal(peer.release(successor!), true);
  });
  row("a contender after the move", (directory, lock) => {
    lock.release(acquire(lock));
    const peer = lockOf(directory);
    let contender: DirectoryLock.Lease | undefined;
    const removal = lockOf(directory, {
      renameSync: (from, to) => {
        fs.renameSync(from, to);
        if (from === directory) contender = acquire(peer);
      },
    });
    assert.equal(removal.remove(), true);
    assert.equal(holder(peer), contender!.generation);
    assert.deepEqual(siblings(directory), ["entry.lock"]);
    assert.equal(peer.release(contender!), true);
  });
  row("a refused move", (directory, lock) => {
    lock.release(acquire(lock));
    const removal = lockOf(directory, {
      renameSync: (from, to) => {
        if (from === directory) throw AuthoredLock.refusal("EBUSY");
        fs.renameSync(from, to);
      },
    });
    assert.equal(removal.remove(), false);
    assert.deepEqual(siblings(directory), ["entry.lock"]);
    assert.deepEqual(lock.inspect(), { state: "released" });
    assert.equal(lock.remove(), true);
  });
  failures.throwIfFailed("a lock went or stayed against its use");
}

const { acquire, holder } = AuthoredLock;

function lockOf(
  directory: string,
  changes: Partial<LockFiles> = {},
): DirectoryLock {
  return new DirectoryLock(directory, {
    label: "unit lock",
    system: { files: AuthoredLock.files(changes) },
  });
}
