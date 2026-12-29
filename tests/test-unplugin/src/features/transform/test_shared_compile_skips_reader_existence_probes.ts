import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a reader protects its content independently of the path
 * (#3332).
 *
 * 1. Publish and adopt one module, then publish another identity.
 * 2. Count manifest existence checks before and after removing the first path.
 * 3. Require only the publisher's check and read the displaced module.
 *
 * @evidence contracts/testing.md#behavioral-verification Direct claims use real files and record access calls during pruning through the supplied operations.
 * @evidence contracts/testing.md#independent-expectations A publisher depends on a path. A reader names its own keys and must keep them even after its path disappears.
 * @evidence contracts/testing.md#distinguishing-cases The same reader faces both a present and an absent path alongside a publisher. The refusal unit covers inaccessible publisher paths.
 * @evidence contracts/testing.md#execution-ownership This unit owns a temporary store and authored publications. No compiler or process starts.
 */
export async function test_shared_compile_skips_reader_existence_probes(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-reader-probes-");
  const first = "a".repeat(32);
  const second = "b".repeat(32);
  const state = "c".repeat(32);
  const file = (identity: string) =>
    path.join(store, `${identity}-${state}.json`);
  const probes: string[] = [];
  const publish = async (identity: string) => {
    const claim = await claimSharedCompile(store, identity, state, {
      adopt: false,
      limits: { publications: 0, bytes: 0 },
      io: {
        ...fs.promises,
        access: async (target, mode) => {
          probes.push(String(target));
          await fs.promises.access(target, mode);
        },
      },
    });
    assert.ok(claim?.kind === "compile");
    try {
      await claim.publish({
        scratchDirectory: store,
        externalInputHashes: {},
        externalInputRealpaths: {},
        result: { type: "success", typescript: { "main.ts": identity } },
      });
    } finally {
      claim.release();
    }
  };
  await publish(first);
  const reader = await claimSharedCompile(store, first, state, {
    adopt: true,
    environment: {},
  });
  if (reader?.kind === "compile") reader.release();
  assert.ok(reader?.kind === "adopt");
  assert.ok(reader.publication.result.type === "success");
  const ledger = new TestFailureLedger();
  for (const remove of [false, true]) {
    await ledger.rowAsync(`manifest removed=${remove}`, async () => {
      if (remove) fs.unlinkSync(file(first));
      probes.length = 0;
      await publish(second);
      assert.deepEqual(
        probes,
        [file(second)],
        "a reader must not probe its manifest for existence",
      );
    });
  }
  ledger.throwIfFailed("reader existence probe rows failed");
  assert.equal(reader.publication.result.typescript["main.ts"], first);
}
