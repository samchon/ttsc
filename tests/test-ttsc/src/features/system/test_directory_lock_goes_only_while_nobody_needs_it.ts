import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockRecord } from "../../../../../packages/ttsc/src/internal/LockRecord";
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
 * 2. Keep a lock that is held, whose history somebody can use or is a link, whose
 *    key is in use, or that is not there. Nothing behind the link goes. A
 *    holder that stood still for forty days keeps its signs of life. An
 *    unpublished generation of that age goes, and a recent one stays.
 * 3. Let a user come and go between the two checks, and let another process take
 *    the lock over from the removal. Both locks stay, and the second one stays
 *    held.
 * 4. Let a contender arrive right after the directory moved aside: it gets a lock
 *    of its own, which the removal does not touch. Let one arrive right before
 *    each of the three steps: the move, the end of the signs and the deletion.
 *    It keeps the lock it got, or gets it after the removal.
 * 5. Refuse the move: the lock stays and is free.
 * 6. Follow the file that proves the holder alive. On POSIX it is open until the
 *    directory has moved (samchon/ttsc#2909). Windows would refuse to move an
 *    open file, so it is closed and removed before.
 * 7. Let a holder give its lock back together with the directory. It takes the
 *    lock no second time. The directory stays when a former generation is in
 *    use, when a successor holds the lock, and when the move is refused, and
 *    only the successor keeps the lock then. A lock that remains held is an
 *    error.
 *
 * @evidence contracts/testing.md#behavioral-verification The production removal runs over real directories. The other process acts in the check or the operation that the case names.
 * @evidence contracts/testing.md#independent-expectations The case holds or frees each lock itself, so it knows who needs the directory.
 * @evidence contracts/testing.md#distinguishing-cases Five reasons to stay stand beside two locks that go. Another process acts before the second check, after it and after the move. Each system of step 6 fails with the order of the other one. Step 7 meets every reason to stay from the side of the holder.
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
    const recent = path.join(directory, `candidate-${"a".repeat(32)}`);
    const forgotten = path.join(directory, `candidate-${"b".repeat(32)}`);
    fs.mkdirSync(recent);
    fs.mkdirSync(forgotten);
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    for (const place of [sign, forgotten]) fs.utimesSync(place, old, old);
    assert.equal(lock.remove(), false);
    assert.equal(holder(lock), held.generation);
    assert.deepEqual([sign, recent, forgotten].map(fs.existsSync), [
      true,
      true,
      false,
    ]);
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
  row("a history that is a link", (directory, lock) => {
    lock.release(acquire(lock));
    const outside = path.join(path.dirname(directory), "outside");
    const foreign = path.join(outside, `candidate-${"a".repeat(32)}`);
    fs.mkdirSync(foreign, { recursive: true });
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    fs.utimesSync(foreign, old, old);
    const retired = path.join(directory, "retired");
    fs.rmdirSync(retired);
    fs.symlinkSync(outside, retired, "junction");
    assert.equal(lock.collect(), "kept");
    assert.equal(lock.remove(), false);
    assert.deepEqual([directory, foreign].map(fs.existsSync), [true, true]);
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
  for (const step of [1, 2, 3])
    row(`a contender before step ${step} of the removal`, (directory, lock) => {
      lock.release(acquire(lock));
      const peer = lockOf(directory);
      let steps = 0;
      let contender: DirectoryLock.Lease | undefined;
      const arrive = (): void => {
        if (++steps === step) contender = peer.take();
      };
      const removal = lockOf(directory, {
        renameSync: (from, to) => {
          if (from === directory) arrive();
          fs.renameSync(from, to);
        },
        rmSync: (place, options) => {
          if (
            String(place).startsWith(`${directory}.candidate-`) ||
            path.basename(String(place)).startsWith("holder-")
          )
            arrive();
          fs.rmSync(place, options);
        },
      });
      removal.remove();
      assert.ok(steps >= step, `the removal has ${steps} steps`);
      if (step === 3) assert.equal(steps, 3, "the removal has a later step");
      // One that was refused finds the lock free after the removal.
      contender ??= acquire(peer);
      assert.equal(holder(peer), contender.generation);
      assert.equal(peer.release(contender), true);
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
  for (const platform of ["darwin", "linux", "win32"] as const)
    row(`the file of the holder on ${platform}`, (directory, lock) => {
      lock.release(acquire(lock));
      const { files, steps } = followSign(directory);
      const removal = new DirectoryLock(directory, {
        label: "unit lock",
        system: { files, platform },
      });
      assert.equal(removal.remove(), true);
      assert.deepEqual(
        steps,
        platform === "win32"
          ? ["close", "remove", "move"]
          : ["move", "close", "remove"],
      );
    });

  row("a holder that needs it no more", (directory) => {
    const renames: string[] = [];
    const lock = lockOf(directory, {
      renameSync: (from, to) => {
        renames.push(path.basename(String(from)));
        fs.renameSync(from, to);
      },
    });
    const lease = acquire(lock);
    renames.length = 0;
    assert.equal(lock.discard(lease), true);
    assert.deepEqual(renames, ["entry.lock"]);
    assert.deepEqual(siblings(directory), []);
  });
  row("a holder whose predecessor may act", (directory, lock) => {
    const former = acquire(lock);
    assert.equal(lock.reclaim(former.generation), "retired");
    assert.equal(lock.discard(acquire(lock)), false);
    assert.deepEqual(lock.inspect(), { state: "released" });
    assert.deepEqual(fs.readdirSync(path.join(directory, "retired")), [
      former.generation,
    ]);
  });
  row("a holder that lost the lock", (directory, lock) => {
    const former = acquire(lock);
    assert.equal(lock.reclaim(former.generation), "retired");
    const successor = acquire(lock);
    assert.equal(lock.discard(former), false);
    assert.equal(holder(lock), successor.generation);
    assert.equal(lock.release(successor), true);
  });
  row("a holder whose directory cannot move", (directory) => {
    const lock = lockOf(directory, {
      renameSync: (from, to) => {
        if (from === directory) throw AuthoredLock.refusal("EBUSY");
        fs.renameSync(from, to);
      },
    });
    assert.equal(lock.discard(acquire(lock)), false);
    assert.deepEqual(lock.inspect(), { state: "released" });
    assert.deepEqual(siblings(directory), ["entry.lock"]);
  });
  row("a holder whose lock remains held", (directory, lock) => {
    const lease = acquire(lock);
    const occupied = path.join(directory, "retired", lease.generation);
    TestProject.writeFiles(occupied, { note: "of somebody else" });
    assert.throws(
      () => lock.discard(lease),
      /^Error: unit lock remains held: /,
    );
    assert.equal(LockRecord.generation(lease.directory), lease.generation);
    fs.rmSync(occupied, { recursive: true });
    assert.equal(lock.release(lease), true);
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

/**
 * Record what happens to the file of a holder and to the directory of its lock.
 * The descriptor belongs to a file beside the lock, so the system of this host
 * moves the directory in either order. Another opening is refused, as Windows
 * and macOS do while the holder lives.
 */
function followSign(directory: string): { files: LockFiles; steps: string[] } {
  const steps: string[] = [];
  const isSign = (file: unknown): boolean =>
    path.basename(String(file)).startsWith("holder-");
  let descriptor: number | undefined;
  return {
    files: AuthoredLock.files({
      closeSync: (closed) => {
        if (closed === descriptor) steps.push("close");
        fs.closeSync(closed);
      },
      openSync: (file, flags, mode) => {
        if (!isSign(file)) return fs.openSync(file, flags, mode);
        if (descriptor !== undefined) throw AuthoredLock.refusal("EBUSY");
        fs.writeFileSync(file, "signs\n");
        return (descriptor = fs.openSync(`${directory}.sign`, "w"));
      },
      renameSync: (from, to) => {
        if (from === directory) steps.push("move");
        fs.renameSync(from, to);
      },
      rmSync: (place, options) => {
        if (isSign(place)) steps.push("remove");
        fs.rmSync(place, options);
      },
    }),
    steps,
  };
}
