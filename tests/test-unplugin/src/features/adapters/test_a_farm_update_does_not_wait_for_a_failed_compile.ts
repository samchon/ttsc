import assert from "node:assert/strict";

import { createFarmRecordUpdates } from "../../../../../packages/unplugin/src/core/farm/createFarmRecordUpdates";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies the wait for an idle Farm 1 compiler ends with a report, and that
 * its timer keeps no process alive.
 *
 * Farm 1 leaves its `compiling` flag set after a compile that failed, and `farm
 * watch` runs on. The adapter looked at that flag for the life of the process,
 * and nobody heard that the update was never sent.
 *
 * 1. Leave the flag set, let an hour of rechecks pass, and assert one report and
 *    no update.
 * 2. Clear the flag, request again, and assert that the update is sent.
 * 3. Wait with the adapter's own timer, and assert that no timer holds the
 *    process, and that the update follows the end of the compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The requests run against a recording compiler shaped like Farm 1.7.11's, and its calls and its log are read.
 * @evidence contracts/testing.md#independent-expectations Farm 1.7.11 clears the flag only after a compile that succeeds. An hour is longer than any compile the adapter waits for, and Node lists each timer that holds a process.
 * @evidence contracts/testing.md#distinguishing-cases A flag that stays set stands beside one that is cleared, and the request after a report beside the first one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The rechecks of the first wait run in microtasks, the case ends the period of the second itself, and no Farm host runs.
 */
export async function test_a_farm_update_does_not_wait_for_a_failed_compile(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a compile that failed", assertFailedCompile);
  await ledger.rowAsync("the adapter's own timer", assertOwnTimer);
  ledger.throwIfFailed("a Farm 1 update waited for a failed compile");
}

const RECORD = "/app/node_modules/.cache/ttsc/unplugin/records/a.json";
const UPDATE = [["update", [RECORD], true], ["writeResourcesToDisk"]];

async function assertFailedCompile(): Promise<void> {
  const { calls, compiler, logged } = createCompiler();
  let waited = 0;
  const updates = createFarmRecordUpdates((recheck, delay) => {
    waited += delay;
    // A wait without an end would hang the case here.
    if (waited >= 3_600_000) compiler.compiling = false;
    queueMicrotask(recheck);
  });
  updates.hooks.configureCompiler.call({}, compiler);
  updates.request(RECORD);
  await settle();
  assert.equal(logged.length, 1, "a wait that ends is reported");
  assert.match(logged[0]!, /Farm update error: .*stayed busy/);
  assert.deepEqual(calls, [], "no update reaches a busy compiler");

  compiler.compiling = false;
  updates.request(RECORD);
  await settle();
  assert.deepEqual(calls, UPDATE);
  assert.equal(logged.length, 1);
}

async function assertOwnTimer(): Promise<void> {
  const { calls, compiler } = createCompiler();
  const updates = createFarmRecordUpdates();
  updates.hooks.configureCompiler.call({}, compiler);
  const holding = () =>
    process.getActiveResourcesInfo().filter((name) => name === "Timeout")
      .length;
  const before = holding();
  updates.request(RECORD);
  await settle();
  assert.equal(holding(), before, "the wait keeps no process alive");
  compiler.compiling = false;
  await expireTimer(10);
  await settle();
  assert.deepEqual(calls, UPDATE);
}

/** A Farm 1 compiler whose first compile has set its flag. */
function createCompiler() {
  const calls: unknown[][] = [];
  const logged: string[] = [];
  return {
    calls,
    compiler: {
      compiling: true,
      config: {
        logger: { error: (message: string) => void logged.push(message) },
      },
      hasModule: () => true,
      update: async (...args: unknown[]) => {
        calls.push(["update", ...args]);
      },
      writeResourcesToDisk: () => {
        calls.push(["writeResourcesToDisk"]);
      },
    },
    logged,
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; ++turn)
    await new Promise((resolve) => setImmediate(resolve));
}
