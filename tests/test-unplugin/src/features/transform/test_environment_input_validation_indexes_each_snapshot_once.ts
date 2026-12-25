import assert from "node:assert/strict";

import { environmentInputMismatch } from "../../../../../packages/unplugin/src/core/transform/validation/environmentInputMismatch";

/**
 * Verifies the cost and native name rules of replaying environment reads.
 *
 * 1. Count key enumerations for zero and many recorded names.
 * 2. Change two values and check that the first mismatch wins.
 *
 * @evidence contracts/testing.md#behavioral-verification A proxy counts the actual key scans of a supplied snapshot during replay.
 * @evidence contracts/testing.md#independent-expectations Windows needs one index of the lexically first spelling. POSIX uses exact property lookups.
 * @evidence contracts/testing.md#distinguishing-cases Empty and absent, own and inherited, differently cased names, and two simultaneous changes distinguish lookup policies.
 * @evidence contracts/testing.md#execution-ownership A synchronous unit supplies all variables and changes no process state.
 */
export function test_environment_input_validation_indexes_each_snapshot_once(): void {
  let scans = 0;
  const variables: NodeJS.ProcessEnv = { mode: "lower", MODE: "", OTHER: "v" };
  const snapshot = new Proxy(variables, {
    ownKeys(target) {
      ++scans;
      return Reflect.ownKeys(target);
    },
  });
  const windows = process.platform === "win32";
  const recorded = {
    mode: windows ? "" : "lower",
    MODE: "",
    missing: null,
    constructor: null,
    OTHER: "v",
  };
  assert.equal(environmentInputMismatch({}, snapshot), undefined);
  assert.equal(scans, 0);
  assert.equal(environmentInputMismatch(recorded, snapshot), undefined);
  assert.equal(scans, windows ? 1 : 0);
  variables.MODE = "changed";
  delete variables.OTHER;
  assert.equal(
    environmentInputMismatch(recorded, snapshot),
    windows ? "mode" : "MODE",
  );
  assert.equal(scans, windows ? 2 : 0);
}
