import assert from "node:assert/strict";
import path from "node:path";

import type { ViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/ViteServeInputWatch";
import { createViteServeWatchHooks } from "../../../../../packages/unplugin/src/core/vite/createViteServeWatchHooks";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the Vite binding hands each batch of the compiler to the server's
 * watch as it came, and offers no hook where no server watches.
 *
 * The batch says whether the compile failed. A lost flag or an unknown
 * registration keeps the module from running again after its repair.
 *
 * 1. Forward a failed and a healthy batch with the token of their registration.
 * 2. Ask for hooks without a watch, for a build and without a command.
 * 3. Let the watch throw, and assert its error leaves the hook.
 *
 * @evidence contracts/testing.md#behavioral-verification createViteServeWatchHooks forwards to a recording watch, and its complete arguments are compared.
 * @evidence contracts/testing.md#independent-expectations The arguments are literals of the test, compared by reference where a copy would hide a rewrite.
 * @evidence contracts/testing.md#distinguishing-cases A failed against a healthy batch, a watching server against three commands without one, and an answer against a throw.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with a scripted watch. No server runs.
 */
export function test_vite_receives_the_batch_of_the_compiler_unchanged(): void {
  const file = path.resolve("src", "main.ts");
  const inputs = Object.freeze([Object.freeze({ file })]);
  const calls: Parameters<ViteServeInputWatch["replace"]>[] = [];
  let failure: Error | undefined;
  const watch: Pick<ViteServeInputWatch, "replace"> = {
    replace(...args) {
      assert.equal(this, watch, "the watch keeps its receiver");
      if (failure !== undefined) throw failure;
      calls.push(args);
    },
  };
  const ledger = new TestFailureLedger();
  const hooks = createViteServeWatchHooks("serve", true, watch, file, 17)!;
  ledger.row("the offered hooks", () => {
    assert.deepEqual(Object.keys(hooks).sort(), [
      "addWatchFiles",
      "membership",
    ]);
    assert.equal(hooks.membership, true);
  });
  for (const failed of [true, undefined])
    ledger.row(`a batch with the flag ${failed}`, () => {
      calls.length = 0;
      hooks.addWatchFiles!(inputs, failed);
      assert.deepEqual(calls, [[file, inputs, failed, 17]]);
      assert.equal(calls[0]![1], inputs, "the batch is not copied");
    });
  for (const [name, command, watching, expected] of [
    ["a server without a watch", "serve", false, {}],
    ["a build", "build", true, undefined],
    ["no command", undefined, true, undefined],
  ] as const)
    ledger.row(name, () =>
      assert.deepEqual(
        createViteServeWatchHooks(command, watching, watch, file, undefined),
        expected,
      ),
    );
  ledger.row("a watch that throws", () => {
    failure = new Error("the watch refused");
    assert.throws(
      () => hooks.addWatchFiles!(inputs, false),
      (error) => error === failure,
    );
  });
  ledger.throwIfFailed("the batches of the Vite binding");
}
