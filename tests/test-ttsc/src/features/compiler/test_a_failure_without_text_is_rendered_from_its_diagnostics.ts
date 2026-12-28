import assert from "node:assert/strict";

import { CompilerDiagnostics } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerDiagnostics";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a failure that came back as structured entries alone is told to the
 * user, because a runtime emit once failed without a word (samchon/ttsc#2121).
 *
 * 1. Render a failed result that has an entry and no text.
 * 2. Leave a result alone that has text, or no entry to render.
 *
 * @evidence contracts/testing.md#behavioral-verification The production renderer returns the result that a command prints.
 * @evidence contracts/testing.md#independent-expectations The line is written by hand in the format of the compiler's own global diagnostics.
 * @evidence contracts/testing.md#distinguishing-cases Text on either stream and the absence of entries are withheld one by one, and the same object has to come back.
 * @evidence contracts/testing.md#execution-ownership A pure function over literal results.
 */
export function test_a_failure_without_text_is_rendered_from_its_diagnostics(): void {
  const silent = {
    diagnostics: [
      {
        category: "error" as const,
        code: 5096,
        file: null,
        messageText: "Option can only be used when noEmit is set.",
      },
    ],
    status: 2,
    stderr: "",
    stdout: "",
  };
  const ledger = new TestFailureLedger();
  ledger.row("entries alone", () =>
    assert.deepEqual(CompilerDiagnostics.renderSilentFailure(silent), {
      ...silent,
      stderr: "error TS5096: Option can only be used when noEmit is set.\n",
    }),
  );
  for (const [name, spoken] of Object.entries({
    "error text": { ...silent, stderr: "reported" },
    "output text": { ...silent, stdout: "reported" },
    "no entry": { ...silent, diagnostics: [] },
  }))
    ledger.row(name, () =>
      assert.equal(CompilerDiagnostics.renderSilentFailure(spoken), spoken),
    );
  ledger.throwIfFailed("text of a failed result");
}
