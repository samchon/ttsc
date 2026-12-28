import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { ttsxLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ttsxLock";
import { pluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginBuildLock";
import type { DirectoryLock } from "../../../../../packages/ttsc/src/system/lock/DirectoryLock";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredLock } from "../../internal/AuthoredLock";

/**
 * Verifies both build locks deny a second acquisition for as long as their
 * holder lives, and no longer.
 *
 * 1. End the interval of a holder that lets its event loop run: its signs are
 *    renewed without a thread (samchon/ttsc#2896), and the release ends the
 *    interval.
 * 2. Let a blocked holder's signs be renewed by one thread, then require a holder
 *    whose pid runs again as another process to be abandoned
 *    (samchon/ttsc#2245), and its file not to stay open. A holder without a
 *    thread withdraws the promise of signs.
 * 3. Empty the records of a held generation as a power loss does. Two observers
 *    must agree on it, the key must be free after one reclamation, and the
 *    other must not touch the successor (samchon/ttsc#2297).
 *
 * @evidence contracts/testing.md#behavioral-verification The locks of a plugin build and of a dependency compile refuse a second acquisition while a live generation stands, and admit one after its release or its end. The files and timers are the real ones.
 * @evidence contracts/testing.md#independent-expectations The leases establish who holds each lock. The authored age of a sign tells whether somebody renewed it, and the emptied files are what a file system leaves after a power loss.
 * @evidence contracts/testing.md#distinguishing-cases A holder file that is held, missing or free, with one live pid, separates the holder from a later process. Either record or both are emptied, without contents or with NUL bytes. The order of two processes belongs to the units of `DirectoryLock`.
 * @evidence contracts/testing.md#execution-ownership The case owns distinct temporary paths and releases each lease. One thread renews a sign and ends with its lease. No child process, native producer or consumer installation runs.
 */
export async function test_build_locks_deny_a_second_acquisition_until_the_live_holder_releases(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-lock-contended-rename-");
  const kinds: Record<string, (name: string) => DirectoryLock> = {
    plugin: (name) => pluginBuildLock(path.join(root, `${name}-plugin`)),
    dependency: (name) => ttsxLock(path.join(root, `${name}-dependency.lock`)),
  };
  const signsOf = (lock: DirectoryLock, lease: DirectoryLock.Lease): string =>
    path.join(lock.directory, `holder-${lease.generation}`);

  // 1. These rows come first, because the oldest interval is the one that ends:
  // the second lock gets its turn only once the release ended the first one's.
  // Both are held from the start, so they never share a descriptor.
  const idle = Object.entries(kinds).map(([kind, open]) => {
    const lock = open("idle");
    return { kind, lease: AuthoredLock.acquire(lock), lock };
  });
  for (const { kind, lease, lock } of idle) {
    const signs = signsOf(lock, lease);
    fs.utimesSync(signs, new Date(0), new Date(0));
    await expireTimer(5_000);
    assert.ok(fs.statSync(signs).mtimeMs > 1_000, kind);
    let threads = 0;
    LockHolder.sustain(lock.directory, lease.generation, () => {
      ++threads;
      return () => undefined;
    });
    assert.equal(threads, 1, "no thread renewed the lock before");
    assert.equal(lock.acquire(), "held", kind);
    assert.equal(lock.release(lease), true);
    assert.equal(lock.release(AuthoredLock.acquire(lock)), true, kind);
  }

  // 2. Here this process stands for a later one that received the holder's pid.
  // Linux tells them apart by the start time, the others by the file only the
  // holder kept open.
  const turn = new Int32Array(new SharedArrayBuffer(4));
  for (const [kind, open] of Object.entries(kinds)) {
    const lock = open("reused");
    const lease = AuthoredLock.acquire(lock);
    assert.equal(lock.inspect().state, "active");

    // A holder about to block this thread is kept alive by another one.
    const signs = signsOf(lock, lease);
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(signs, past, past);
    const before = fs.statSync(signs).mtimeMs;
    lease.sustain();
    while (fs.statSync(signs).mtimeMs === before) Atomics.wait(turn, 0, 0, 1);
    LockHolder.sustain(lock.directory, lease.generation, () =>
      assert.fail("the signs are renewed already"),
    );

    LockHolder.drop(lock.directory, lease.generation);
    assert.equal(fs.existsSync(signs), false);
    assert.equal(
      lock.inspect().state,
      "active",
      "a missing file proves nothing",
    );
    if (process.platform === "linux")
      AuthoredLock.rewriteOwner(lock, { start: "1" });
    else fs.writeFileSync(signs, "signs\n");
    assert.equal(lock.inspect().state, "abandoned", kind);
    // A file the look left open could not be opened exclusively (`O_EXLOCK`).
    if (process.platform !== "linux")
      fs.closeSync(
        fs.openSync(
          signs,
          fs.constants.O_RDWR |
            (process.platform === "win32"
              ? 0x10000000
              : 0x20 | fs.constants.O_NONBLOCK),
        ),
      );
    assert.equal(lock.release(lease), true);
    assert.equal(fs.existsSync(signs), false);
  }

  // Without a thread nobody renews the signs, so the file promises none.
  const threadless = kinds.dependency!("threadless");
  const unrenewed = AuthoredLock.acquire(threadless);
  const promise = (): number =>
    fs.statSync(signsOf(threadless, unrenewed)).size;
  assert.notEqual(promise(), 0);
  LockHolder.sustain(
    threadless.directory,
    unrenewed.generation,
    () => undefined,
  );
  assert.equal(promise(), 0);
  assert.equal(threadless.release(unrenewed), true);

  // 3. A power loss keeps the published names and loses what was in the files.
  for (const [kind, open] of Object.entries(kinds))
    for (const [name, records] of [
      ["generation", { generation: "" }],
      ["owner", { "owner.json": "\0\0" }],
      ["both", { generation: "\0", "owner.json": "" }],
    ] as const) {
      const label = `emptied ${name} of the ${kind} lock`;
      const lock = open(`emptied-${name}`);
      const crashed = AuthoredLock.acquire(lock);
      LockHolder.drop(lock.directory, crashed.generation);
      for (const [file, contents] of Object.entries(records))
        fs.writeFileSync(path.join(crashed.directory, file), contents);
      const marker = path.join(lock.directory, "protocol-v3");
      if (fs.existsSync(marker)) fs.writeFileSync(marker, "");
      const first = lock.inspect();
      assert.ok(first.state === "abandoned", label);
      assert.deepEqual(open(`emptied-${name}`).inspect(), first, label);
      assert.equal(lock.reclaim(first.generation), "retired", label);
      const next = AuthoredLock.acquire(lock);
      assert.equal(lock.reclaim(first.generation), "changed", label);
      assert.equal(AuthoredLock.holder(lock), next.generation, label);
      assert.equal(lock.release(next), true, label);
    }
}
