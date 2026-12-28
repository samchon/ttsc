import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredStateLock } from "../../internal/shared-compile/AuthoredStateLock";
import { createLockClaims } from "../../internal/shared-compile/createLockClaims";

/**
 * Verifies a claim whose owner record comes late, or is refused, leaves the
 * lock to the worker that took it meanwhile.
 *
 * The record names the holder. Written over that of a successor it would take
 * the lock from it, and cleaning up after a refusal could remove the lock of
 * the successor (samchon/ttsc#3569).
 *
 * 1. Let another worker take the lock right before the record is written.
 * 2. Write the record, or refuse it, and compare what the successor holds.
 * 3. Publish the result of the successor, and see what the late claim answers.
 *
 * @evidence contracts/testing.md#behavioral-verification A real claim writes its record while another real generation takes the same lock, and the files of that generation are read back.
 * @evidence contracts/testing.md#independent-expectations Only the successor held the lock when the record came, so its record keeps its bytes. The adopted result names the literal publisher.
 * @evidence contracts/testing.md#distinguishing-cases A record that is written could replace that of the successor, and one that is refused could end in a removal.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. The supplied pause publishes, so nothing waits.
 */
export async function test_a_late_owner_record_leaves_the_lock_to_its_successor(): Promise<void> {
  const { acquire, dispose, lock, store } = await createLockClaims();
  const [identity, state] = ["a".repeat(32), "b".repeat(64)];
  const record = path.join(lock, "current", "owner.json");
  const ledger = new TestFailureLedger();
  try {
    for (const [label, refused, expected] of [
      ["a record that is written late", false, ["adopt", "/late", 1]],
      ["a record that is refused", true, [undefined, undefined, 0]],
    ] as const)
      await ledger.rowAsync(label, async () => {
        const seen: { bytes?: string; successor?: string } = {};
        let waits = 0;
        const stands = (): void => {
          assert.equal(AuthoredStateLock.holder(lock), seen.successor);
          assert.equal(fs.readFileSync(record, "utf8"), seen.bytes);
          assert.deepEqual(
            fs.readdirSync(lock).filter((name) => name.startsWith("candidate")),
            [],
            "nothing of the late claim remains",
          );
        };
        const answer = await acquire({
          adopt: true,
          clock: {
            now: () => 0,
            pause: async () => {
              ++waits;
              stands();
              AuthoredStateLock.free(lock);
              await store.publish(
                identity,
                state,
                store.publication({}, "/late"),
              );
            },
          },
          files: {
            writeFileSync: (file, data, options) => {
              if (
                seen.successor === undefined &&
                path.basename(String(file)) === "owner.json"
              ) {
                seen.successor = AuthoredStateLock.succeed(lock);
                seen.bytes = fs.readFileSync(record, "utf8");
                if (refused)
                  throw Object.assign(new Error("full"), { code: "ENOSPC" });
              }
              fs.writeFileSync(file, data, options);
            },
          },
        });
        assert.ok(seen.successor !== undefined, "the record was late");
        if (refused) {
          stands();
          AuthoredStateLock.free(lock);
        }
        assert.deepEqual(
          [
            answer?.kind,
            answer?.kind === "adopt"
              ? answer.publication.scratchDirectory
              : undefined,
            waits,
          ],
          expected,
        );
        fs.rmSync(store.manifest(identity, state), { force: true });
        assert.deepEqual(store.locks(), []);
      });
  } finally {
    await dispose();
  }
  ledger.throwIfFailed("a late record reached the lock of a successor");
}
