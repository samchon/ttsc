import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { withoutSystemTemp } from "../../../../utils/src/withoutSystemTemp";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies that the JS factory's evaluated-config cache keeps working when no
 * system temporary directory qualifies.
 *
 * Every system candidate inside a project turned the cache off, so each lint
 * run evaluated a script config again. The selector now ends with the
 * installation's `node_modules/.cache/ttsc/temp`, the directory the Go host's
 * cache also falls back to. The system temporary directories are made operation
 * project roots for each load, the case a project that contains them presents,
 * so only the installation candidate remains.
 *
 * 1. Evaluate a script config once and find its entry below
 *    `node_modules/.cache/ttsc/temp/ttsc-lint-config-cache`.
 * 2. Load it again and observe no second evaluation.
 * 3. With a linked `node_modules/.cache`, evaluate on every load and write nothing
 *    through the link.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the factory with a counted evaluator and asserts the written cache entry, the reuse and the refusal.
 * @evidence contracts/testing.md#independent-expectations The documented `node_modules/.cache/ttsc/temp/ttsc-lint-config-cache` layout and the count of evaluations define every expectation.
 * @evidence contracts/testing.md#distinguishing-cases A first evaluation that writes, an unchanged load that reuses, and a linked `.cache` that refuses the cache. A qualified system temporary directory belongs to test_lint_descriptor_decides_from_supplied_evaluations.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process with a supplied evaluation and starts nothing.
 */
export function test_lint_config_cache_falls_back_to_the_installation_temp(): void {
  const root = LintConfigCase.tree({
    "installed/lint.config.mjs": "export default {};\n",
    "installed/node_modules/dep/package.json": "{}\n",
    "installed/source/entry.txt": "",
    "linked/lint.config.mjs": "export default {};\n",
    "linked/node_modules/dep/package.json": "{}\n",
    "linked/source/entry.txt": "",
    "target/kept.txt": "",
  });
  let evaluations = 0;
  const load = (name: string): number => {
    const config = path.join(root, name, "lint.config.mjs");
    const source = path.join(root, name, "source");
    evaluations = 0;
    const { contributors } = withoutSystemTemp(() =>
      describeLintPlugin(LintConfigCase.context(config), {
        cached: true,
        evaluate: () => {
          ++evaluations;
          return {
            dependencies: [LintConfigCase.fileRecord(config)],
            entries: [{ namespace: "demo", source }],
            environment: { reads: [] },
          };
        },
      }),
    );
    assert.deepEqual(contributors, [{ name: "demo", source }]);
    return evaluations;
  };

  assert.equal(load("installed"), 1);
  assert.equal(
    fs
      .readdirSync(
        path.join(
          root,
          "installed/node_modules/.cache/ttsc/temp/ttsc-lint-config-cache",
        ),
      )
      .filter((name) => name.endsWith(".json")).length,
    1,
    "the evaluation was not cached below the installation",
  );
  assert.equal(load("installed"), 0, "an unchanged config was evaluated again");

  fs.symlinkSync(
    path.join(root, "target"),
    path.join(root, "linked/node_modules/.cache"),
    "junction",
  );
  assert.equal(load("linked"), 1);
  assert.equal(load("linked"), 1, "a linked .cache supplied a cache");
  assert.deepEqual(fs.readdirSync(path.join(root, "target")), ["kept.txt"]);
}
