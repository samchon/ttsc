import assert from "node:assert/strict";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies one kept generation writes a record of the project below the tool
 * directory of each host that asks.
 *
 * A host reads only the record below its own directory. If the generation
 * counted as recorded after the first host, the second one would restore its
 * modules without a proof.
 *
 * 1. Deliver one module for two hosts with tool directories of their own.
 * 2. Read both records, and compare their places and what they name.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc registers a record with each host, and the reader of the product reads both files back.
 * @evidence contracts/testing.md#independent-expectations The test chose both directories. One project and config give one file name, and each host asked once.
 * @evidence contracts/testing.md#distinguishing-cases The first host against a second one over the same generation.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler and no host run.
 */
export async function test_each_tool_directory_gets_a_record_of_its_own(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  const generation = fixture.keep(fixture.observe());
  const records: string[] = [];
  const ledger = new TestFailureLedger();
  try {
    for (const name of ["a", "b"])
      await ledger.rowAsync(`the host ${name}`, async () => {
        const toolDirectory = fixture.at(`node_modules/hosts/${name}/.ttsc`);
        const registered: string[] = [];
        const output = await fixture.deliver(fixture.modules[0]!, {
          project: {
            toolDirectory,
            register: ({ record }) => void registered.push(record),
          },
        });
        assert.equal(output?.code, fixture.code);
        assert.equal(fixture.cache.get(fixture.key), generation);
        assert.equal(registered.length, 1);
        const record = registered[0]!;
        records.push(record);
        assert.equal(path.dirname(record), path.join(toolDirectory, "records"));
        const stored = readProjectRecordFile(record);
        assert.equal(stored?.root, fixture.root);
        assert.equal(stored?.tsconfig, fixture.good.tsconfig);
      });
    ledger.row("both records", () => {
      assert.equal(new Set(records).size, 2);
      assert.equal(new Set(records.map((file) => path.basename(file))).size, 1);
    });
  } finally {
    fixture.dispose();
  }
  ledger.throwIfFailed("the records of two hosts");
}
