import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../../packages/ttsc/src/system/lock/LockFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that a look at a lock and a release concern the generation they
 * found first, although the lock changes hands while its files are read.
 *
 * A look reads several files, and each can belong to another holder. Mixed,
 * they would tell that a live successor ended, and a waiter would build beside
 * it.
 *
 * 1. Refuse the id for four reads: the fifth one answers. Refuse it once and hand
 *    the lock over meanwhile: the look names the successor, and the late
 *    release leaves it alone. An id that stays wrong is an error, and a folder
 *    in its place is no id.
 * 2. Release the lock right after its id was read: it is free, also when a
 *    successor took it or its directory went as well. A release that loses the
 *    directory there frees nothing.
 * 3. End the holder right after its generation was confirmed: the lock is free if
 *    the holder released it first, and abandoned if it did not.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock reads real files, and the other process acts between two of these reads through a second instance of the lock.
 * @evidence contracts/testing.md#independent-expectations The case decides who holds the lock after each step, so each answer follows from its own order.
 * @evidence contracts/testing.md#distinguishing-cases A refusal that passes stands beside one with a handoff and one that stays. Each end after the confirmation occurs with and without a release, and through an absent process as well as through a file that the system freed.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder, releases its leases and starts no process.
 */
export function test_directory_lock_answers_about_one_generation(): void {
  const root = TestProject.tmpdir("ttsc-lock-generation-");
  const failures = new TestFailureLedger();
  let count = 0;
  const row = (name: string, body: (directory: string) => void): void =>
    failures.row(name, () => body(path.join(root, `${count++}.lock`)));
  row("an id that is refused for a moment", refusedBriefly);
  row("an id that is none", noId);
  for (const step of ["inspect", "release"] as const)
    row(`a handoff behind a refused id: ${step}`, (directory) =>
      handsOver(directory, step),
    );
  row("a release after a refused id", releasesLate);
  row("a directory that left before a release", losesDirectory);
  for (const then of ["nothing", "successor", "removal"] as const)
    row(`a release during a look, then ${then}`, (directory) =>
      releasesDuringLook(directory, then),
    );
  // A free file tells of an end only where the system frees it with a process.
  for (const end of LockHolder.RECORD.held === true
    ? (["absent", "closed"] as const)
    : (["absent"] as const))
    for (const released of [true, false])
      row(`an ${end} holder, released: ${released}`, (directory) =>
        endsAfterConfirmation(directory, end, released),
      );
  failures.throwIfFailed("an answer mixed two holders of a lock");
}

const { acquire, holder } = AuthoredLock;

function lockOf(directory: string, files?: LockFiles): DirectoryLock {
  return new DirectoryLock(directory, {
    label: "unit lock",
    system: files && { files },
  });
}

/**
 * Act at the reads of the held id, counted from one: before a read that is then
 * refused, or after the one that was answered.
 */
function atReads(
  directory: string,
  act: { refuse?: (read: number) => boolean; after?: (read: number) => void },
): LockFiles {
  const id = path.join(directory, "current", "generation");
  let reads = 0;
  let opened: number | undefined;
  return AuthoredLock.files({
    openSync: (file, flags, mode) => {
      if (file !== id) return fs.openSync(file, flags, mode);
      // Counted apart: without `refuse` the call skips its argument as well.
      const read = ++reads;
      if (act.refuse?.(read) === true) throw AuthoredLock.refusal("EBUSY");
      return (opened = fs.openSync(file, flags, mode));
    },
    closeSync: (descriptor) => {
      fs.closeSync(descriptor);
      if (descriptor !== opened) return;
      opened = undefined;
      act.after?.(reads);
    },
  });
}

function refusedBriefly(directory: string): void {
  const peer = lockOf(directory);
  const lease = acquire(peer);
  const lock = lockOf(directory, atReads(directory, { refuse: (n) => n < 5 }));
  assert.equal(holder(lock), lease.generation);
  assert.equal(peer.release(lease), true);
}

function noId(directory: string): void {
  const lock = lockOf(directory);
  const lease = acquire(lock);
  const id = path.join(lease.directory, "generation");
  fs.writeFileSync(id, "no generation id");
  const seen = lock.inspect();
  assert.ok(seen.state === "invalid", seen.state);
  assert.match(seen.error.message, /^unit lock has no valid generation: /);
  fs.rmSync(id);
  fs.mkdirSync(id);
  assert.equal(LockRecord.generation(lease.directory), null);
  fs.rmdirSync(id);
  fs.writeFileSync(id, `${lease.generation}\n`);
  assert.equal(lock.release(lease), true);
}

function handsOver(directory: string, step: "inspect" | "release"): void {
  const peer = lockOf(directory);
  const lease = acquire(peer);
  let successor: DirectoryLock.Lease | undefined;
  const lock = lockOf(
    directory,
    atReads(directory, {
      refuse: (read) => {
        if (read !== 1) return false;
        assert.equal(peer.release(lease), true);
        successor = acquire(peer);
        return true;
      },
    }),
  );
  if (step === "inspect") {
    const seen = holder(lock);
    assert.ok(successor);
    assert.equal(seen, successor.generation);
  } else assert.equal(lock.release(lease), false);
  assert.ok(successor);
  assert.equal(holder(peer), successor.generation);
  assert.equal(peer.release(successor), true);
}

function releasesLate(directory: string): void {
  const lease = acquire(lockOf(directory));
  const lock = lockOf(
    directory,
    atReads(directory, { refuse: (read) => read === 1 }),
  );
  assert.equal(lock.release(lease), true);
  assert.deepEqual(lock.inspect(), { state: "released" });
}

function losesDirectory(directory: string): void {
  const lease = acquire(lockOf(directory));
  const lock = lockOf(
    directory,
    atReads(directory, {
      after: () => {
        // Windows removes no file that its holder has open.
        LockHolder.drop(directory, lease.generation);
        fs.rmSync(directory, { recursive: true });
      },
    }),
  );
  assert.equal(lock.release(lease), false);
  assert.equal(fs.existsSync(directory), false);
}

function releasesDuringLook(
  directory: string,
  then: "nothing" | "successor" | "removal",
): void {
  const peer = lockOf(directory);
  const lease = acquire(peer);
  let successor: DirectoryLock.Lease | undefined;
  const lock = lockOf(
    directory,
    atReads(directory, {
      after: (read) => {
        if (read !== 1) return;
        assert.equal(peer.release(lease), true);
        if (then === "successor") successor = acquire(peer);
        if (then === "removal") fs.rmSync(directory, { recursive: true });
      },
    }),
  );
  assert.deepEqual(lock.inspect(), { state: "released" });
  assert.equal(successor !== undefined, then === "successor");
  if (successor !== undefined) {
    assert.equal(holder(peer), successor.generation);
    assert.equal(peer.release(successor), true);
  }
  if (then === "removal") assert.equal(fs.existsSync(directory), false);
  else
    assert.deepEqual(
      fs.readdirSync(directory).sort(),
      ["protocol-v3", "retired"],
      "a look leaves nothing behind",
    );
}

function endsAfterConfirmation(
  directory: string,
  end: "absent" | "closed",
  released: boolean,
): void {
  const peer = lockOf(directory);
  const lease = acquire(peer);
  if (end === "absent")
    AuthoredLock.rewriteOwner(peer, { pid: AuthoredLock.ABSENT_PID });
  let confirmed = false;
  const lock = lockOf(
    directory,
    atReads(directory, {
      after: (read) => {
        if (read !== 2) return;
        confirmed = true;
        if (released) assert.equal(peer.release(lease), true);
        else LockHolder.drop(directory, lease.generation);
        if (end === "closed")
          fs.writeFileSync(
            path.join(directory, `holder-${lease.generation}`),
            "signs\n",
          );
      },
    }),
  );
  assert.equal(lock.inspect().state, released ? "released" : "abandoned");
  assert.equal(confirmed, true);
  if (!released) assert.equal(peer.release(lease), true);
}
