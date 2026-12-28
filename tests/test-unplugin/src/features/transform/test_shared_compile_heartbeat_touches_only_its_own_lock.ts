import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the holder of a lock renews its date once per second, only while it
 * holds the lock, and stops when it releases it.
 *
 * A waiter takes a lock whose date stands still for 15 seconds. A holder that
 * did not renew it would lose a long compile, and one that renewed the lock of
 * its successor would keep that lock alive after the successor died.
 *
 * 1. Claim the lock, beat once, and compare the date of the lock.
 * 2. Refuse the renewal, and require the beat to end without an error.
 * 3. Give the lock to a successor, beat again, and require the old date.
 * 4. Release the claim twice, and require one stop.
 *
 * @evidence contracts/testing.md#behavioral-verification claimSharedCompile holds a real lock directory, and its own beat writes the date.
 * @evidence contracts/testing.md#independent-expectations The old date is an authored literal, so any renewal changes it. The period has to be far below the 15 seconds after which a waiter takes the lock.
 * @evidence contracts/testing.md#distinguishing-cases The same beat runs as the holder, against a refusal, and after a takeover.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The beats are supplied, so no timer runs.
 */
export async function test_shared_compile_heartbeat_touches_only_its_own_lock(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-unplugin-heartbeat-");
  const [identity, state] = ["a".repeat(32), "b".repeat(32)] as const;
  const lock = path.join(store, `${identity}-${state}.lock`);
  const old = new Date("2020-01-01T00:00:00Z");
  const beats: { beat: () => Promise<void>; milliseconds: number }[] = [];
  let stops = 0;
  let refused = false;
  const claim = await claimSharedCompile(store, identity, state, {
    adopt: false,
    io: {
      ...fs.promises,
      utimes: async (...args) => {
        if (refused) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
        await fs.promises.utimes(...args);
      },
    },
    repeat: (beat, milliseconds) => {
      beats.push({ beat, milliseconds });
      return () => void (stops += 1);
    },
  });
  assert.ok(claim?.kind === "compile");
  assert.deepEqual(
    beats.map(({ milliseconds }) => milliseconds),
    [1_000],
  );
  const { beat } = beats[0]!;
  const dated = async (): Promise<number> => {
    fs.utimesSync(lock, old, old);
    await beat();
    return fs.statSync(lock).mtimeMs;
  };
  assert.ok((await dated()) > old.getTime(), "a held lock is renewed");
  refused = true;
  assert.equal(await dated(), old.getTime());
  refused = false;
  fs.writeFileSync(path.join(lock, "owner"), `${process.pid}:successor`);
  assert.equal(await dated(), old.getTime(), "a lost lock is left alone");
  assert.equal(stops, 0);
  claim.release();
  claim.release();
  assert.equal(stops, 1);
  assert.ok(fs.existsSync(lock), "the successor keeps its lock");
}
