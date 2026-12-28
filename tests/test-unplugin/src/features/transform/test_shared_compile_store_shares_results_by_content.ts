import assert from "node:assert/strict";
import fs from "node:fs";

import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCompileWorkers } from "../../internal/shared-compile/createCompileWorkers";
import { createSharedCompileStore } from "../../internal/shared-compile/createSharedCompileStore";

/**
 * Verifies a store shares a result of any size, and that an edit adds the text
 * of the changed module alone.
 *
 * A publication was one document that was refused above a size, so every worker
 * compiled a large project for itself (samchon/ttsc#2143).
 *
 * 1. Let three workers ask at once for a result larger than the store's budget.
 * 2. Publish two modules, then the same two with one edited.
 *
 * @evidence contracts/testing.md#behavioral-verification Real claims publish and adopt in one store, and its files are counted.
 * @evidence contracts/testing.md#independent-expectations The text is twice the budget by its literal length. Two new texts are two payloads, and one edit is one more.
 * @evidence contracts/testing.md#distinguishing-cases A result over the budget, a first publication against one that shares a module with it, and the marker of the last against the earlier state.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary store. No compiler runs; a claim that may compile is counted as a compile.
 */
export async function test_shared_compile_store_shares_results_by_content(): Promise<void> {
  const store = createSharedCompileStore();
  const { compiles, run } = createCompileWorkers(store, {
    bytes: 4096,
    publications: 2,
  });
  const [first, second] = ["1".repeat(32), "2".repeat(32)] as const;
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a result over the budget", async () => {
    const large = { "large.ts": `export const x = "${"x".repeat(8192)}";\n` };
    const answers = await Promise.all(
      [0, 1, 2].map(() => run("a".repeat(32), first, large)),
    );
    assert.equal(compiles(), 1, "three workers compile it once");
    assert.deepEqual(answers, [large, large, large]);
  });
  await ledger.rowAsync("an edit of one module", async () => {
    const identity = "f".repeat(32);
    const texts = (revision: number) => ({
      "a.ts": `export const a = ${revision};\n`,
      "b.ts": "export const b = 1;\n",
    });
    const before = {
      payloads: store.payloads().length,
      published: store.published().length,
    };
    await run(identity, first, texts(1));
    const stored = store.payloads();
    assert.deepEqual(
      { payloads: stored.length, published: store.published().length },
      { payloads: before.payloads + 2, published: before.published + 1 },
    );
    await run(identity, second, texts(2));
    assert.equal(
      store.payloads().filter((name) => !stored.includes(name)).length,
      1,
      "one edit writes one payload",
    );
    assert.ok(store.published().includes(`${identity}-${second}`));

    const markers = store.uses().filter((name) => name.startsWith(identity));
    assert.equal(markers.length, 1, "one state of the identity is in use");
    const [published, owner, ...extra] = markers[0]!.split(".");
    assert.equal(published, `${identity}-${second}`);
    assert.equal(extra.length, 0);
    assert.equal(owner?.split("_").at(-1), ProcessOwner.name());
    assert.equal(fs.readFileSync(store.use(markers[0]!), "utf8"), "");
  });
  ledger.throwIfFailed("results that share their content");
}
