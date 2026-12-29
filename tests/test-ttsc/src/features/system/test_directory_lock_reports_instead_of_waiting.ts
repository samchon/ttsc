import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../../packages/ttsc/src/system/lock/LockFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that a lock which must not block its thread answers after one
 * attempt, while an ordinary one goes on until the other process is out of the
 * way.
 *
 * Windows refuses to move a directory while another process reads a file in it.
 * A bundler runs its plugins on one thread, so a wait there stops every module
 * of the build. A command that owns its process waits instead.
 *
 * 1. Refuse the rename of the held generation with each code of a busy file. The
 *    recovery and the release answer after one attempt each, and the lock stays
 *    held. Another code is an error.
 * 2. Refuse the id of the generation. The lock counts as held by somebody unknown,
 *    after one read for each question.
 * 3. Refuse the look at the directory itself: the lock cannot be used.
 * 4. Refuse the rename twice for an ordinary lock on Windows. The third attempt
 *    frees it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock runs over real directories, with one operation refused as the system refuses it. The case counts the attempts.
 * @evidence contracts/testing.md#independent-expectations One attempt for each call follows from the contract that a report never waits, and the case itself decides how often it refuses.
 * @evidence contracts/testing.md#distinguishing-cases Three codes of contention stand beside one that is an error, three refused operations have three answers, and the waiting lock meets the same refusal.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder and starts no process. The platform is a value that it supplies.
 */
export function test_directory_lock_reports_instead_of_waiting(): void {
  const root = TestProject.tmpdir("ttsc-lock-reports-");
  const failures = new TestFailureLedger();
  for (const code of ["EACCES", "EBUSY", "EPERM"])
    failures.row(`a rename refused with ${code}`, () =>
      refusesRename(path.join(root, `${code}.lock`), code),
    );
  failures.row("an unreadable generation", () =>
    refusesRead(path.join(root, "read.lock")),
  );
  failures.row("an unreadable directory", () =>
    refusesLook(path.join(root, "look.lock")),
  );
  failures.row("a lock that waits", () => waits(path.join(root, "wait.lock")));
  failures.throwIfFailed("a lock waited, or gave up too early");
}

const { acquire, holder } = AuthoredLock;

function lockOf(
  directory: string,
  contention: "report" | "wait",
  changes: Partial<LockFiles> = {},
  platform = process.platform,
): DirectoryLock {
  return new DirectoryLock(directory, {
    contention,
    label: "unit lock",
    system: { files: AuthoredLock.files(changes), platform },
  });
}

/** Refuse to move the held generation, `times` times. */
function refuseMove(directory: string, code: string, times = Infinity) {
  let attempts = 0;
  return {
    attempts: () => attempts,
    changes: {
      renameSync: (from: fs.PathLike, to: fs.PathLike) => {
        if (from === path.join(directory, "current") && ++attempts <= times)
          throw AuthoredLock.refusal(code);
        fs.renameSync(from, to);
      },
    },
  };
}

function refusesRename(directory: string, code: string): void {
  const free = lockOf(directory, "report");
  const lease = acquire(free);
  const refused = refuseMove(directory, code);
  const lock = lockOf(directory, "report", refused.changes);
  assert.equal(lock.reclaim(lease.generation), "busy");
  assert.equal(refused.attempts(), 1);
  assert.equal(holder(lock), lease.generation);
  assert.equal(lock.release(lease), false);
  assert.equal(refused.attempts(), 2);
  assert.equal(lease.owns(), true);

  const broken = lockOf(
    directory,
    "report",
    refuseMove(directory, "EIO").changes,
  );
  assert.throws(() => broken.reclaim(lease.generation), { code: "EIO" });
  assert.throws(() => broken.release(lease), { code: "EIO" });
  assert.equal(free.release(lease), true);
}

function refusesRead(directory: string): void {
  const free = lockOf(directory, "report");
  const lease = acquire(free);
  let reads = 0;
  const lock = lockOf(directory, "report", {
    openSync: (file, flags, mode) => {
      if (path.basename(String(file)) === "generation") {
        ++reads;
        throw AuthoredLock.refusal("EBUSY");
      }
      return fs.openSync(file, flags, mode);
    },
  });
  assert.deepEqual(lock.inspect(), {
    state: "active",
    owner: "lock generation without a readable generation",
  });
  assert.equal(reads, 1);
  assert.equal(lock.reclaim(lease.generation), "busy");
  assert.equal(reads, 2);
  assert.equal(lock.release(lease), false);
  assert.equal(reads, 3);
  assert.equal(free.release(lease), true);
}

function refusesLook(directory: string): void {
  const free = lockOf(directory, "report");
  const lease = acquire(free);
  const lock = lockOf(directory, "report", {
    lstatSync: (() => {
      throw AuthoredLock.refusal("EACCES");
    }) as LockFiles["lstatSync"],
  });
  const seen = lock.inspect();
  assert.ok(seen.state === "invalid", seen.state);
  assert.equal((seen.error as NodeJS.ErrnoException).code, "EACCES");
  assert.equal(lock.collect(), "kept");
  assert.equal(lock.remove(), false);
  assert.equal(free.release(lease), true);
}

function waits(directory: string): void {
  const refused = refuseMove(directory, "EBUSY", 2);
  const lock = lockOf(directory, "wait", refused.changes, "win32");
  const lease = acquire(lock);
  assert.equal(lock.release(lease), true);
  assert.equal(refused.attempts(), 3);
  assert.deepEqual(fs.readdirSync(directory).sort(), [
    "protocol-v3",
    "retired",
  ]);
  assert.deepEqual(fs.readdirSync(path.join(directory, "retired")), []);
}
