import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";
import { createLockClaims } from "../../internal/shared-compile/createLockClaims";

/**
 * Verifies a damaged store cannot keep a transform waiting for a publication
 * that no worker can write (#3388).
 *
 * 1. Claim over a link, a link to nothing, a file and a directory of another kind.
 * 2. Refuse a look at the lock, its record, its takeover or its acquisition, and
 *    check that the holder keeps it.
 * 3. Release or replace the holder at a look or during a takeover, and let the
 *    waiter try again.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Real claims meet real entries. The pause counts waits and bounds a stalled
 *   claim. Each refusal targets one operation of the lock.
 * @evidence contracts/testing.md#independent-expectations
 *   A caller without a claim can compile locally. An unusable lock gives it
 *   nothing to wait for. A lock that could not be read for a moment is worth
 *   one wait.
 * @evidence contracts/testing.md#distinguishing-cases
 *   Broken and live links, foreign entries and denied operations leave no
 *   claim. A concurrent change allows a later claim. The units of DirectoryLock
 *   own how each of its operations answers a refusal.
 * @evidence contracts/testing.md#execution-ownership
 *   The exported unit uses one temporary store, per-call filesystem operations
 *   and a pause callback. No compiler, child process or timer delay is needed.
 */
export async function test_shared_compile_bypasses_unusable_locks(): Promise<void> {
  const { acquire, dispose, hold, lock, store } = await createLockClaims();
  const current = path.join(lock, "current");
  const refuse = (code: string): never => {
    throw Object.assign(new Error("denied"), { code });
  };
  const ask = async (
    files: Partial<typeof fs> = {},
    look: () => void = () => undefined,
  ) => {
    let waits = 0;
    const claim = await acquire({
      clock: {
        now: () => 0,
        pause: async () => {
          if (++waits > 1) throw new Error("stalled waiter");
          look();
        },
      },
      files,
    });
    if (claim?.kind === "compile") claim.release();
    return { claim: claim?.kind, waits };
  };
  const ledger = new TestFailureLedger();

  const target = path.join(store.directory, "target");
  const kept = path.join(target, "current");
  const kind = process.platform === "win32" ? "junction" : "dir";
  for (const [label, make, remains] of [
    [
      "a link",
      () => {
        fs.mkdirSync(kept, { recursive: true });
        fs.symlinkSync(target, lock, kind);
      },
      () => fs.lstatSync(lock).isSymbolicLink() && fs.existsSync(kept),
    ],
    [
      "a link to nothing",
      () => {
        fs.mkdirSync(target, { recursive: true });
        fs.symlinkSync(target, lock, kind);
        fs.rmSync(target, { recursive: true });
      },
      () => fs.lstatSync(lock).isSymbolicLink(),
    ],
    [
      "a file",
      () => fs.writeFileSync(lock, "other"),
      () => fs.readFileSync(lock, "utf8") === "other",
    ],
    [
      "a directory of another kind",
      () => {
        fs.mkdirSync(lock);
        fs.writeFileSync(path.join(lock, "owner"), "other");
      },
      () => fs.readFileSync(path.join(lock, "owner"), "utf8") === "other",
    ],
  ] as const)
    await ledger.rowAsync(label, async () => {
      make();
      try {
        assert.deepEqual(await ask(), { claim: undefined, waits: 0 });
        assert.equal(remains(), true, "it is left alone");
      } finally {
        if (fs.lstatSync(lock).isDirectory())
          fs.rmSync(lock, { recursive: true });
        else fs.unlinkSync(lock);
      }
    });

  for (const [label, files, waits] of [
    [
      "a look that is refused",
      {
        lstatSync: ((place: string, options: fs.StatSyncOptions) =>
          place === lock
            ? refuse("EACCES")
            : fs.lstatSync(place, options)) as typeof fs.lstatSync,
      },
      0,
    ],
    [
      "a record that is refused",
      {
        openSync: (file, flags, mode) =>
          file === path.join(current, "generation")
            ? refuse("EACCES")
            : fs.openSync(file, flags, mode),
      },
      1,
    ],
    [
      "a takeover that is refused",
      {
        renameSync: (from, to) =>
          from === current ? refuse("EIO") : fs.renameSync(from, to),
      },
      0,
    ],
  ] as [string, Partial<typeof fs>, number][])
    await ledger.rowAsync(label, async () => {
      const dead = await hold();
      AuthoredStateLock.rewrite(lock, { pid: AuthoredStateLock.ABSENT_PID });
      const generation = AuthoredStateLock.holder(lock);
      try {
        assert.deepEqual(await ask(files), { claim: undefined, waits });
        assert.equal(AuthoredStateLock.holder(lock), generation);
      } finally {
        dead.release();
      }
    });
  await ledger.rowAsync("a free lock that nobody gets", async () => {
    let attempts = 0;
    const answer = await ask({
      renameSync: (from, to) => {
        if (to === current) {
          ++attempts;
          refuse("EPERM");
        }
        fs.renameSync(from, to);
      },
    });
    assert.deepEqual(answer, { claim: undefined, waits: 0 });
    assert.equal(attempts, 3);
  });

  await ledger.rowAsync("a release right before the look", async () => {
    const holder = await hold();
    const answer = await ask({
      lstatSync: ((place: string, options: fs.StatSyncOptions) => {
        if (place === lock) holder.release();
        return fs.lstatSync(place, options);
      }) as typeof fs.lstatSync,
    });
    assert.deepEqual(answer, { claim: "compile", waits: 0 });
  });
  for (const replaced of [false, true])
    await ledger.rowAsync(`a takeover, replaced: ${replaced}`, async () => {
      const dead = await hold();
      AuthoredStateLock.rewrite(lock, { pid: AuthoredStateLock.ABSENT_PID });
      let changed = false;
      let successor: string | undefined;
      const answer = await ask(
        {
          renameSync: (from, to) => {
            if (from === current && !changed) {
              changed = true;
              if (replaced) successor = AuthoredStateLock.succeed(lock);
              else AuthoredStateLock.free(lock);
            }
            fs.renameSync(from, to);
          },
        },
        () => {
          assert.equal(AuthoredStateLock.holder(lock), successor);
          if (replaced) AuthoredStateLock.free(lock);
        },
      );
      dead.release();
      assert.deepEqual(answer, { claim: "compile", waits: 1 });
    });
  ledger.row("what remains", () => assert.deepEqual(store.locks(), []));
  await dispose();
  ledger.throwIfFailed("a lock that no worker can use");
}
