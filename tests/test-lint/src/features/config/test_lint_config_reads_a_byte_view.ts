import assert from "node:assert/strict";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies that config discovery accepts a standard byte view (#3467).
 *
 * 1. Provide plain JSON in the middle of a larger array without Node types.
 * 2. Require the shortcut and digest to use only the selected bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification The descriptor exposes its chosen digest and calls the evaluator only when needed.
 * @evidence contracts/testing.md#independent-expectations The authored JSON string supplies the expected hash.
 * @evidence contracts/testing.md#distinguishing-cases Either extra byte makes the JSON invalid. A plain array decodes differently from a Node buffer.
 * @evidence contracts/testing.md#execution-ownership The case owns the config and supplies its reader and evaluator in process.
 */
export function test_lint_config_reads_a_byte_view(): void {
  const json = '{"rules":{}}';
  const root = LintConfigCase.tree({ "lint.config.json": json });
  const file = path.join(root, "lint.config.json");
  const bytes = new TextEncoder().encode("!" + json + "!");
  const result = describeLintPlugin(LintConfigCase.context(file), {
    cached: false,
    readConfig: () => bytes.subarray(1, -1),
    evaluate: () => assert.fail("failed to decode a standard byte view"),
  });
  assert.equal(result.hostInputHashes?.[file], LintConfigCase.sha256(json));
}
