import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import type { LockFiles } from "../../../../../packages/ttsc/src/system/lock/LockFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies that taking a lock ends in a complete generation, in one of the two
 * answers for a lock that was not obtained, or in an error, and that it leaves
 * nothing else behind.
 *
 * 1. Remove the folder of the lock before the private directory is made, and
 *    before it is renamed, as a collection does. The answer is that the lock
 *    was removed, and asking again takes it (samchon/ttsc#3910).
 * 2. Refuse the owner record while somebody else holds the lock. The error reaches
 *    the caller, and the holder keeps its lock (samchon/ttsc#3569).
 * 3. Remove the folder around the lock. Its owner makes it again, at most three
 *    times (samchon/ttsc#2853).
 * 4. Put a file, a link and a directory of another kind in the place of the lock.
 *    Each is named and left alone, and so is a file in the place of the holder.
 *    A kind that a machine crash emptied counts.
 * 5. Let another contender publish the directory first, and hold the lock in it.
 * 6. Take the lock from a holder that ended, and from one that releases it right
 *    after the first attempt. One call does it, and the history empties.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock runs over real directories. Another process acts inside the file operation that the case names.
 * @evidence contracts/testing.md#independent-expectations Nobody holds a lock whose folder is gone, and a holder that did nothing keeps its lock.
 * @evidence contracts/testing.md#distinguishing-cases The same folder disappears at two steps, a refused file fails with another code, and four things stand in the place of a lock. A live holder of step 5 keeps the lock that the two of step 6 lose, so a call that recovers nobody fails the one and a call that recovers anybody the other.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary folder and starts no process.
 */
export function test_directory_lock_is_taken_whole_or_not_at_all(): void {
  const root = TestProject.tmpdir("ttsc-lock-taken-");
  const failures = new TestFailureLedger();
  let count = 0;
  const open = (): string => path.join(root, `case-${count++}`, "entry.lock");
  for (const unmarked of [true, undefined] as const)
    for (const step of ["mkdirSync", "renameSync"] as const)
      failures.row(`removed before ${step}, unmarked: ${unmarked}`, () =>
        removes(open(), step, unmarked),
      );
  failures.row("a refused record", () => refuses(open()));
  failures.row("a folder around the lock", () => surrounds(open()));
  failures.row("something else in the place", () => meets(root));
  failures.row("another contender was first", () => loses(open()));
  for (const end of ["killed", "released"] as const)
    failures.row(`a holder that ended: ${end}`, () => succeeds(open(), end));
  failures.throwIfFailed("a lock was taken in part");
}

const { acquire, holder } = AuthoredLock;

const LABEL = "unit lock";

function removes(
  directory: string,
  step: "mkdirSync" | "renameSync",
  unmarked?: true,
): void {
  fs.mkdirSync(path.dirname(directory));
  let removals = 0;
  const remove = (from: unknown): void => {
    // The private directory of a generation, not that of a new lock.
    if (path.dirname(String(from)) !== directory) return;
    if (!path.basename(String(from)).startsWith("candidate-")) return;
    ++removals;
    fs.rmSync(directory, { recursive: true });
  };
  const files = AuthoredLock.files(
    step === "mkdirSync"
      ? {
          mkdirSync: ((place: string, options?: fs.MakeDirectoryOptions) => {
            remove(place);
            return fs.mkdirSync(place, options);
          }) as LockFiles["mkdirSync"],
        }
      : {
          renameSync: (from, to) => {
            remove(from);
            fs.renameSync(from, to);
          },
        },
  );
  const use = { label: LABEL, unmarked };
  const lock = new DirectoryLock(directory, { ...use, system: { files } });
  assert.equal(lock.acquire(), "removed");
  assert.equal(lock.take(), undefined, "two attempts are all it makes");
  assert.equal(removals, 3);
  assert.deepEqual(fs.readdirSync(path.dirname(directory)), []);
  assert.deepEqual(lock.inspect(), { state: "released" });

  const next = new DirectoryLock(directory, use);
  assert.equal(next.release(acquire(next)), true);
}

function refuses(directory: string): void {
  fs.mkdirSync(path.dirname(directory));
  const lock = new DirectoryLock(directory, { label: LABEL });
  const held = acquire(lock);
  const refused = new DirectoryLock(directory, {
    label: LABEL,
    system: {
      files: AuthoredLock.files({
        writeFileSync: (file, data, options) => {
          if (path.basename(String(file)) === "owner.json")
            throw AuthoredLock.refusal("ENOSPC");
          fs.writeFileSync(file, data, options);
        },
      }),
    },
  });
  assert.throws(() => refused.acquire(), { code: "ENOSPC" });
  assert.equal(holder(lock), held.generation);
  assert.deepEqual(fs.readdirSync(directory).sort(), [
    "current",
    `holder-${held.generation}`,
    "protocol-v3",
    "retired",
  ]);
  assert.equal(lock.release(held), true);
}

function surrounds(directory: string): void {
  const parent = path.dirname(directory);
  assert.throws(
    () => new DirectoryLock(directory, { label: LABEL }).acquire(),
    { code: "ENOENT" },
  );
  let prepared = 0;
  const helpless = new DirectoryLock(directory, {
    label: LABEL,
    prepare: () => void ++prepared,
  });
  assert.throws(() => helpless.acquire(), { code: "ENOENT" });
  assert.equal(prepared, 3);
  const lock = new DirectoryLock(directory, {
    label: LABEL,
    prepare: () => void fs.mkdirSync(parent),
  });
  assert.equal(lock.release(acquire(lock)), true);
  assert.deepEqual(fs.readdirSync(parent), ["entry.lock"]);
}

function meets(root: string): void {
  const outside = path.join(root, "outside");
  TestProject.writeFiles(root, {
    "outside/keep": "keep",
    "file.lock": "a file",
    "kind.lock/owner.json": "{}",
    "old.lock/protocol-v3": "another version\n",
    "emptied.lock/protocol-v3": "\0\0",
  });
  fs.symlinkSync(outside, path.join(root, "link.lock"), "junction");
  const lockOf = (name: string, unmarked?: true): DirectoryLock =>
    new DirectoryLock(path.join(root, name), { label: LABEL, unmarked });
  for (const name of ["file.lock", "link.lock"])
    for (const lock of [lockOf(name), lockOf(name, true)]) {
      const message = `${LABEL} is no ordinary directory: ${lock.directory}`;
      assert.throws(() => lock.acquire(), { message });
      const seen = lock.inspect();
      assert.ok(seen.state === "invalid", seen.state);
      assert.equal(seen.error.message, message);
      assert.equal(lock.collect(), "kept");
    }
  for (const name of ["kind.lock", "old.lock"]) {
    const lock = lockOf(name);
    assert.throws(() => lock.acquire(), {
      message: `${LABEL} is of another kind: ${lock.directory}`,
    });
    assert.equal(fs.readdirSync(lock.directory).length, 1);
  }
  assert.deepEqual(fs.readdirSync(outside), ["keep"]);
  assert.equal(fs.readFileSync(path.join(root, "file.lock"), "utf8"), "a file");

  for (const unmarked of [true, undefined] as const) {
    const lock = lockOf(`place-${unmarked}.lock`, unmarked);
    assert.equal(lock.release(acquire(lock)), true);
    const place = path.join(lock.directory, "current");
    fs.writeFileSync(place, "a file");
    assert.equal(lock.acquire(), "held", "nobody else removed the lock");
    assert.equal(lock.take(), undefined);
    const seen = lock.inspect();
    assert.ok(seen.state === "invalid", seen.state);
    assert.equal(
      seen.error.message,
      `${LABEL} is no ordinary directory: ${place}`,
    );
    assert.equal(fs.readFileSync(place, "utf8"), "a file");
    assert.deepEqual(
      fs.readdirSync(lock.directory).filter((name) => /candidate-/.test(name)),
      [],
    );
  }

  const emptied = lockOf("emptied.lock");
  assert.equal(emptied.release(acquire(emptied)), true);
}

function loses(directory: string): void {
  fs.mkdirSync(path.dirname(directory));
  const first = new DirectoryLock(directory, { label: LABEL });
  let lease: DirectoryLock.Lease | undefined;
  const second = new DirectoryLock(directory, {
    label: LABEL,
    system: {
      files: AuthoredLock.files({
        renameSync: (from, to) => {
          if (to === directory) lease ??= acquire(first);
          fs.renameSync(from, to);
        },
      }),
    },
  });
  assert.equal(second.acquire(), "held");
  assert.ok(lease);
  assert.equal(second.take(), undefined, "a live holder keeps its lock");
  assert.equal(holder(second), lease.generation);
  assert.deepEqual(fs.readdirSync(path.dirname(directory)), ["entry.lock"]);
  assert.equal(first.release(lease), true);
}

function succeeds(directory: string, end: "killed" | "released"): void {
  fs.mkdirSync(path.dirname(directory));
  const former = new DirectoryLock(directory, { label: LABEL });
  let held: DirectoryLock.Lease | undefined;
  if (end === "killed") AuthoredLock.abandon(former);
  else held = acquire(former);
  const lock = new DirectoryLock(directory, {
    label: LABEL,
    system: {
      files: AuthoredLock.files({
        renameSync: (from, to) => {
          try {
            fs.renameSync(from, to);
          } catch (error) {
            if (held !== undefined) assert.equal(former.release(held), true);
            held = undefined;
            throw error;
          }
        },
      }),
    },
  });
  const lease = lock.take();
  assert.ok(lease, "the lock was left to an ended holder");
  assert.equal(holder(former), lease.generation);
  assert.equal(lock.release(lease), true);
  assert.deepEqual(fs.readdirSync(path.join(directory, "retired")), []);
}
