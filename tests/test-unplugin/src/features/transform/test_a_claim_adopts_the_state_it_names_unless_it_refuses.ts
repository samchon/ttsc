import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a claim that refuses adoption compiles beside a present publication,
 * and that a claim which allows it gets the state it names.
 *
 * A caller refuses after it found the publication wanting. Two states of one
 * project differ only in their name, so a mix-up would deliver the output of
 * older sources.
 *
 * 1. Publish two states of one identity with different texts.
 * 2. Claim the first without adoption, and release it.
 * 3. Claim the second with adoption.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims read one store, and the answer, the value and the bytes on the disk are compared.
 * @evidence contracts/testing.md#independent-expectations Both texts are literals, and a refused publication keeps the bytes that it had before.
 * @evidence contracts/testing.md#distinguishing-cases A refused against an allowed adoption, and two states that differ in one text.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. No compiler runs, and the texts are written by the test.
 */
export async function test_a_claim_adopts_the_state_it_names_unless_it_refuses(): Promise<void> {
  const store = createSharedCompileStore();
  const identity = "a".repeat(32);
  const [first, second] = ["1".repeat(32), "2".repeat(32)] as const;
  const value = (revision: number) =>
    store.publication({
      "src/main.ts": `export const revision = ${revision};\n`,
    });
  await store.publish(identity, first, value(1));
  const published = value(2);
  await store.publish(identity, second, published);

  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a claim that refuses", async () => {
    const manifest = store.manifest(identity, first);
    const before = fs.readFileSync(manifest);
    const claim = await store.refuse(identity, first);
    assert.equal(claim?.kind, "compile");
    if (claim?.kind === "compile") claim.release();
    assert.deepEqual(fs.readFileSync(manifest), before);
  });
  await ledger.rowAsync("a claim that allows it", async () => {
    const claim = await store.adopt(identity, second);
    if (claim?.kind === "compile") claim.release();
    assert.ok(claim?.kind === "adopt");
    assert.notEqual(claim.publication, published, "it is read from the store");
    assert.deepEqual(claim.publication, published);
  });
  ledger.throwIfFailed("claims of published states");
}
