import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { TtscProjectRecordUnwritableError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscProjectRecordUnwritableError";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createModuleDeliveryFixture } from "../../internal/transform-project-cache/createModuleDeliveryFixture";

/**
 * Verifies a host without a record of the project may not keep the output in a
 * build, and gets none while it watches.
 *
 * The record tells a host when a kept output is old. A build ends before that
 * matters, so it only loses its cache. A watching host would show the old
 * output for good.
 *
 * 1. Put a file where the folder of the records belongs.
 * 2. Deliver twice to a build, and once more from a later compile. The hosts name
 *    no session, so the process warns once (samchon/ttsc#3956).
 * 3. Deliver to a watching host, which is refused.
 * 4. Make the folder, and deliver to the watching host again.
 *
 * @evidence contracts/testing.md#behavioral-verification transformTtsc delivers from one kept generation, and the hooks, the warnings of the process and the files on the disk are compared.
 * @evidence contracts/testing.md#independent-expectations No system writes a file below a file. Each delivery to a build withdraws once, one place is worth one warning, and a refusal is no withdrawal.
 * @evidence contracts/testing.md#distinguishing-cases A build against a watching host, a first against a repeated failure, a later compile against the same one, and the blocked against the repaired place.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. It listens for the warnings of this process that name its own record.
 */
export async function test_a_record_that_cannot_be_written_refuses_a_watching_host(): Promise<void> {
  const fixture = createModuleDeliveryFixture();
  let generation = fixture.keep(fixture.observe());
  const folder = (name: string): string =>
    fixture.at(`node_modules/hosts/${name}/.ttsc`);
  const registered: string[] = [];
  const warnings: Error[] = [];
  let withdrawals = 0;
  const deliver = async (toolDirectory: string, watching: boolean) =>
    (
      await fixture.deliver(fixture.modules[0]!, {
        markVolatile: () => void ++withdrawals,
        project: {
          toolDirectory,
          ...(watching ? { watching } : {}),
          register: ({ record }) => void registered.push(record),
        },
      })
    )?.code;

  // A place that can be written tells how the project's record is named.
  assert.equal(await deliver(folder("writable"), false), fixture.code);
  assert.equal(registered.length, 1);
  assert.equal(withdrawals, 0);
  const records = path.join(folder("blocked"), "records");
  const record = path.join(records, path.basename(registered.pop()!));
  fs.mkdirSync(folder("blocked"), { recursive: true });
  fs.writeFileSync(records, "a file where the folder belongs\n");
  const onWarning = (warning: Error & { code?: string }): void => {
    if (
      warning.code === "TTSC_PROJECT_RECORD_UNWRITABLE" &&
      warning.message.includes(record)
    )
      warnings.push(warning);
  };
  // A warning is emitted in the next turn of the process.
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  process.on("warning", onWarning);
  try {
    const ledger = new TestFailureLedger();
    for (const delivery of ["first", "second"]) {
      await ledger.rowAsync(`blocked build ${delivery}`, async () => {
        assert.equal(
          await deliver(folder("blocked"), false),
          fixture.code,
          delivery,
        );
        assert.equal(fixture.cache.get(fixture.key), generation, delivery);
      });
    }
    ledger.throwIfFailed("blocked build delivery rows failed");
    await turn();
    assert.deepEqual(registered, []);
    assert.equal(withdrawals, 2, "each output is withdrawn from the host");
    assert.equal(warnings.length, 1, "one place is told once");
    assert.equal(fs.existsSync(record), false);

    generation = fixture.keep(fixture.observe());
    assert.equal(await deliver(folder("blocked"), false), fixture.code);
    assert.equal(fixture.cache.get(fixture.key), generation);
    await turn();
    assert.equal(withdrawals, 3);
    assert.equal(warnings.length, 1, "a later compile is told nothing again");

    await assert.rejects(deliver(folder("blocked"), true), (error: unknown) => {
      assert.ok(error instanceof TtscProjectRecordUnwritableError);
      assert.equal(error.record, record);
      assert.ok(error.cause instanceof Error);
      return true;
    });
    assert.equal(fixture.cache.get(fixture.key), generation);
    assert.deepEqual(registered, []);
    assert.equal(withdrawals, 3, "a refusal is no output to withdraw");
    assert.equal(fs.existsSync(record), false);

    fs.unlinkSync(records);
    fs.mkdirSync(records);
    assert.equal(await deliver(folder("blocked"), true), fixture.code);
    assert.equal(fixture.cache.get(fixture.key), generation);
    assert.deepEqual(registered, [record]);
    assert.equal(readProjectRecordFile(record)?.root, fixture.root);
    assert.equal(withdrawals, 3);
    await turn();
    assert.equal(warnings.length, 1, "neither step warns again");
  } finally {
    process.off("warning", onWarning);
    fixture.dispose();
  }
}
