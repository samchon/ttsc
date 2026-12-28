import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies a plain JSON configuration never asks for a script evaluation.
 *
 * An evaluation is a process, and data that declares no plugin and no base has
 * nothing to run.
 *
 * 1. Write JSON configurations without plugins or extends, one behind a byte order
 *    mark.
 * 2. Describe the plugin with an evaluator that throws.
 * 3. Require the descriptor name and no contributors.
 *
 * @evidence contracts/testing.md#behavioral-verification The factory returns its descriptor without contributors for each configuration, while any request for an evaluation fails its row.
 * @evidence contracts/testing.md#independent-expectations A JSON object with only a rules map can declare no contributor and executes no user code, so the literal empty list needs no evaluator.
 * @evidence contracts/testing.md#distinguishing-cases Plain rules, plain rules after a leading byte order mark, an empty object, an empty array, and an array containing null and a rules object cover the object and array decisions. Null plugins and extends remain absent declarations. The descriptor case beside it owns configurations that do need an evaluation.
 * @evidence contracts/testing.md#execution-ownership This named source unit calls the authored factory over a private JSON fixture with its evaluator supplied as an argument. It changes no environment, installs nothing and starts no process.
 */
export function test_plain_json_config_does_not_require_a_script_evaluator(): void {
  const root = LintConfigCase.tree({ "ttsc-lint.config.json": "{}" });
  const config = path.join(root, "ttsc-lint.config.json");
  const failures = new TestFailureLedger();
  for (const content of [
    '{"rules":{"no-var":"error"}}',
    // A leading byte order mark, as Windows PowerShell 5 writes, is still
    // plain JSON.
    '\uFEFF{"rules":{"no-var":"error"}}',
    "{}",
    "[]",
    '[null,{"rules":{"no-var":"error"}}]',
    '{"plugins":null,"extends":null,"rules":{}}',
  ])
    failures.row(content, () => {
      fs.writeFileSync(config, content);
      const descriptor = describeLintPlugin(LintConfigCase.context(config), {
        cached: true,
        evaluate: () => assert.fail("asked for an evaluation"),
      });
      assert.equal(descriptor.name, "@ttsc/lint");
      assert.deepEqual(descriptor.contributors ?? [], []);
    });
  failures.throwIfFailed("Plain JSON configurations were judged wrongly.");
}
