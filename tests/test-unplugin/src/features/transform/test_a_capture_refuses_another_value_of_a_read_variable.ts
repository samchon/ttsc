import assert from "node:assert/strict";

import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies a capture admits a generation only while each variable its plugins
 * read has the recorded value.
 *
 * A worker can adopt the compile of another process. Admission is the last look
 * at the environment before that output is served.
 *
 * 1. Record one variable with a value and one that was absent.
 * 2. Admit under the recorded values, beside a variable nobody read.
 * 3. Refuse another value, a missing value and a value where none was, and name
 *    the variable.
 *
 * @evidence contracts/testing.md#behavioral-verification captureUniversalHostInputValidation judges an authored envelope, and its failures are compared whole.
 * @evidence contracts/testing.md#independent-expectations Output lowered for one value is wrong for any other. The recorded values and the environments are literals.
 * @evidence contracts/testing.md#distinguishing-cases A changed, a missing and an added value against the recorded ones and an unread variable.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that passes each environment as an argument. No compiler runs.
 */
export function test_a_capture_refuses_another_value_of_a_read_variable(): void {
  const ledger = new TestFailureLedger();
  for (const [name, environment, refused] of [
    ["the recorded values", { MODE: "production", OTHER: "any" }, []],
    ["another value", { MODE: "test" }, ["MODE"]],
    ["a missing value", {}, ["MODE"]],
    ["a value where none was", { MODE: "production", UNSET: "1" }, ["UNSET"]],
  ] as [string, NodeJS.ProcessEnv, string[]][])
    ledger.row(name, () => {
      const fixture = createCachedDeliveryUnitFixture();
      try {
        const { failures, validation } = captureUniversalHostInputValidation(
          {
            ...fixture.good,
            result: {
              type: "success",
              typescript: { "src/main.ts": "export const value = 1;\n" },
              environmentInputs: { MODE: "production", UNSET: null },
            },
          },
          fixture.file,
          environment,
        );
        assert.deepEqual(
          failures.entries.map(({ kind, detail }) => ({ kind, detail })),
          refused.map((detail) => ({ kind: "environment-changed", detail })),
        );
        assert.equal(validation !== undefined, refused.length === 0);
      } finally {
        fixture.dispose();
      }
    });
  ledger.throwIfFailed("the environment of a captured generation");
}
