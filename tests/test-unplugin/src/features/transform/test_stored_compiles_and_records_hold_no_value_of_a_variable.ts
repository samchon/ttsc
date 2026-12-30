import assert from "node:assert/strict";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import type { TtscProjectRegistration } from "../../../../../packages/unplugin/src/core/transform/watch/TtscProjectRegistration";
import { notifyProjectRecord } from "../../../../../packages/unplugin/src/core/transform/watch/notifyProjectRecord";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { environmentDigest } from "../../../../utils/src/internal/environmentDigest";
import { filesHolding } from "../../../../utils/src/internal/filesHolding";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies the files that the adapters keep hold no value of a variable that a
 * plugin read, and that an adopter still gets the values.
 *
 * A lint config can read a token, and CI uploads cache folders. The shared
 * compiles and the project records kept each value as it was
 * (samchon/ttsc#3916).
 *
 * 1. Publish a compile whose plugin read a token and an unset variable, and adopt
 *    it under the same environment.
 * 2. Deliver a generation with the same reads, which writes its project record.
 * 3. Search every file for the token and for its digest.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims and a real delivery write the files, and the test reads the bytes of each.
 * @evidence contracts/testing.md#independent-expectations The token is a literal of the test, and `environmentDigest` spells its stored form without product code.
 * @evidence contracts/testing.md#distinguishing-cases The digest has to be found where the token is not, so a file that dropped the variable fails too. The unset variable keeps a digest of its own.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store and project. No compiler or host starts.
 */
export async function test_stored_compiles_and_records_hold_no_value_of_a_variable(): Promise<void> {
  const token = "token-of-a-user-5f1c";
  const environmentInputs = { TOKEN: token, UNSET: null };
  const ledger = new TestFailureLedger();
  const searchFiles = (directory: string): void => {
    assert.deepEqual(filesHolding(directory, token), []);
    for (const value of Object.values(environmentInputs))
      assert.equal(filesHolding(directory, environmentDigest(value)).length, 1);
  };

  await ledger.rowAsync("a shared compile", async () => {
    const store = createSharedCompileStore();
    const [identity, state] = ["a".repeat(32), "b".repeat(32)];
    const publication = store.publication({ "main.ts": "export {};\n" });
    const published = {
      ...publication,
      result: { ...publication.result, environmentInputs },
    };
    await store.publish(identity, state, published);
    searchFiles(store.directory);
    const claim = await claimSharedCompile(store.directory, identity, state, {
      adopt: true,
      environment: { TOKEN: token },
    });
    assert.ok(claim?.kind === "adopt");
    assert.deepEqual(claim.publication, published);
    searchFiles(store.directory);
  });

  const fixture = createCachedDeliveryUnitFixture();
  try {
    ledger.row("a project record", () => {
      const { good } = fixture;
      const { result } = good;
      assert.ok(result.type === "success");
      const toolDirectory = path.join(good.projectRoot, ".ttsc", "record");
      const handed: TtscProjectRegistration[] = [];
      notifyProjectRecord(
        {
          register: (registration) => void handed.push(registration),
          toolDirectory,
          watching: false,
        },
        { ...good, result: { ...result, environmentInputs } },
        false,
        () => [{ file: good.tsconfig }],
      );
      assert.equal(handed.length, 1);
      searchFiles(toolDirectory);
      assert.deepEqual(
        readProjectRecordFile(handed[0]!.record)?.environmentInputs,
        { TOKEN: environmentDigest(token), UNSET: environmentDigest(null) },
      );
    });
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("A file kept the value of a variable");
}
