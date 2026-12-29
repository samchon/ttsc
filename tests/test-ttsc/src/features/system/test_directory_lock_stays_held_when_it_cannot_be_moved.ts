import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../../packages/ttsc/src/system/lock/LockFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that a lock which cannot be freed stays held, keeps the file that
 * tells about its holder, and says so.
 *
 * A release that removed the file while its generation stayed left waiters
 * nothing to judge the holder by, and they waited for ten minutes
 * (samchon/ttsc#3387, samchon/ttsc#3468).
 *
 * 1. Hide the id of the held generation. Neither the late release of a former
 *    holder nor a recovery moves it, and only the release of the holder itself
 *    ends its signs of life. With the id back, the release succeeds.
 * 2. Occupy the place in the history. A recovery is refused and leaves no record.
 *    The release throws and ends the signs. Without the obstacle it succeeds.
 * 3. Remove the history after every creation, as a collection does: the recovery
 *    gives up after three. Remove it once: the second creation is enough.
 * 4. Refuse the history. A missing folder leaves the lock held, and any other
 *    refusal is an error.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock meets a missing record, an occupied place and a folder that disappears. The supplied renewal reports when its owner ends it.
 * @evidence contracts/testing.md#independent-expectations The case holds the lock itself, so it knows who may free it. The three creations are the documented bound.
 * @evidence contracts/testing.md#distinguishing-cases An unreadable id, an occupied place, a history removed every time and one removed once, and two codes of a refusal separate uncertainty, obstruction and interference.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder, starts no thread and no process, and frees each lock.
 */
export function test_directory_lock_stays_held_when_it_cannot_be_moved(): void {
  const root = TestProject.tmpdir("ttsc-lock-stays-");
  const failures = new TestFailureLedger();
  failures.row("an unreadable generation", () =>
    unreadable(path.join(root, "unreadable.lock")),
  );
  failures.row("an occupied place", () =>
    occupied(path.join(root, "occupied.lock")),
  );
  failures.row("a history that disappears", () =>
    disappearing(path.join(root, "disappearing.lock")),
  );
  failures.throwIfFailed("a lock was freed or lost its evidence");
}

const { acquire, holder } = AuthoredLock;

function lockOf(directory: string, files?: LockFiles): DirectoryLock {
  return new DirectoryLock(directory, {
    label: "unit lock",
    system: files && { files },
  });
}

/** Replace the renewal of a lease and count its ends. */
function countStops(lock: DirectoryLock, lease: DirectoryLock.Lease) {
  let stops = 0;
  LockHolder.sustain(lock.directory, lease.generation, () => () => ++stops);
  return {
    sign: path.join(lock.directory, `holder-${lease.generation}`),
    stops: () => stops,
  };
}

function unreadable(directory: string): void {
  const lock = lockOf(directory);
  const spent = acquire(lock);
  assert.equal(lock.release(spent), true);
  const held = acquire(lock);
  const { sign, stops } = countStops(lock, held);
  const record = path.join(held.directory, "generation");
  const hidden = path.join(directory, "hidden");
  const refused = /^unit lock has no valid generation: /;
  fs.renameSync(record, hidden);
  try {
    assert.throws(() => lock.release(spent), { message: refused });
    assert.throws(() => lock.reclaim(held.generation), { message: refused });
    assert.equal(stops(), 0, "somebody else ended the signs");
    const seen = lock.inspect();
    assert.ok(seen.state === "invalid", seen.state);
    assert.match(seen.error.message, refused);
    assert.throws(() => lock.release(held), { message: refused });
    assert.equal(stops(), 1);
    assert.equal(fs.existsSync(sign), true);
  } finally {
    fs.renameSync(hidden, record);
  }
  assert.equal(lock.release(held), true);
  assert.deepEqual([stops(), fs.existsSync(sign)], [1, false]);
}

function occupied(directory: string): void {
  const lock = lockOf(directory);
  const held = acquire(lock);
  const { sign, stops } = countStops(lock, held);
  const place = path.join(directory, "retired", held.generation);
  TestProject.writeFiles(place, { file: "of somebody else" });

  assert.equal(lock.reclaim(held.generation), "busy");
  assert.equal(stops(), 0);
  assert.deepEqual(
    fs.readdirSync(path.join(held.directory, "observers")),
    [],
    "the recovery is over",
  );
  assert.throws(() => lock.release(held), {
    message: `unit lock remains held: ${held.directory}`,
  });
  assert.deepEqual([stops(), fs.existsSync(sign)], [1, true]);
  assert.equal(held.owns(), true);

  fs.renameSync(place, path.join(directory, "aside"));
  assert.equal(lock.release(held), true);
  assert.deepEqual([stops(), fs.existsSync(sign)], [1, false]);
}

function disappearing(directory: string): void {
  const lock = lockOf(directory);
  const { generation } = acquire(lock);
  const retired = path.join(directory, "retired");
  fs.rmdirSync(retired);
  let created = 0;
  /** Recover while `react` answers each creation of the history. */
  const reclaim = (react: () => void) => {
    created = 0;
    return lockOf(
      directory,
      AuthoredLock.files({
        mkdirSync: ((place: string, options?: fs.MakeDirectoryOptions) => {
          if (place !== retired) return fs.mkdirSync(place, options);
          ++created;
          return react();
        }) as LockFiles["mkdirSync"],
      }),
    ).reclaim(generation);
  };
  const removed = (): void => {
    fs.mkdirSync(retired);
    fs.rmdirSync(retired);
  };
  assert.equal(reclaim(removed), "busy");
  assert.equal(created, 3);
  assert.equal(
    reclaim(() => {
      throw AuthoredLock.refusal("ENOENT");
    }),
    "busy",
  );
  assert.throws(
    () =>
      reclaim(() => {
        throw AuthoredLock.refusal("EACCES");
      }),
    { code: "EACCES" },
  );
  assert.equal(holder(lock), generation, "the lock is still held");

  assert.equal(
    reclaim(() => (created === 1 ? removed() : fs.mkdirSync(retired))),
    "retired",
  );
  assert.equal(created, 2);
  assert.deepEqual(lock.inspect(), { state: "released" });
}
