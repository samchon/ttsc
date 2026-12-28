import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies a module that another plugin rewrote before the delivery keeps the
 * output of its file, and that a generation reports it once.
 *
 * The compiler reads the file, so its output stays right for the project while
 * the file does. A compile for each such delivery would never settle.
 *
 * 1. Deliver one module twice with another text than its file has.
 * 2. Deliver other modules, the same one as it is, and one by a timed address.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc answers from one kept generation, whose own list names each module that it reported.
 * @evidence contracts/testing.md#independent-expectations The output is written into the answer of the compiler. The test changes no file, so the output has to stay, and it rewrites one module, so the list has one entry.
 * @evidence contracts/testing.md#distinguishing-cases A rewritten text twice against the text of the file, and the rewritten module against its neighbors.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler runs; the warning text on the error stream is not read here.
 */
export async function test_a_delivered_text_that_differs_from_the_file_is_reported_once(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const { cache, code, key, modules, source } = fixture;
  const cached = fixture.observe();
  const generation = fixture.keep(cached);
  const rewritten = modules[1]!;
  const ledger = new TestFailureLedger();
  try {
    assert.equal((await fixture.deliver(modules[0]!))?.code, code);
    assert.equal(cached.divergentDeliveryReported, undefined);
    for (const round of ["the first time", "again"])
      await ledger.rowAsync(`a rewritten text ${round}`, async () => {
        const output = await fixture.deliver(
          rewritten,
          undefined,
          source + "// an earlier plugin rewrote this delivery\n",
        );
        assert.equal(output?.code, code, "the output of the file stays");
        assert.equal(fs.readFileSync(rewritten, "utf8"), source);
      });
    for (const [name, address] of [
      ["another module", modules[2]!],
      ["the module as its file is", rewritten],
      ["a timed address", modules[0]! + "?t=1"],
    ] as const)
      await ledger.rowAsync(name, async () => {
        const output = await fixture.deliver(address, undefined, source);
        assert.equal(output?.code, code);
      });
    ledger.row("the report", () =>
      assert.deepEqual([...cached.divergentDeliveryReported!], [rewritten]),
    );
    ledger.row("the generation", () =>
      assert.equal(cache.get(key), generation, "no delivery replaced it"),
    );
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("the delivery of a rewritten text");
}
