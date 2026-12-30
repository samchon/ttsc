import assert from "node:assert/strict";
import path from "node:path";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies that the plugin factory evaluates a config again when a variable of
 * this process that the config read has another value (samchon/ttsc#3906).
 *
 * The cache compared files alone, so a config that chooses its contributors by
 * a variable kept those of the first run until a file changed.
 *
 * 1. Load a config whose evaluation read a variable, twice under one value.
 *    Require one evaluation.
 * 2. Load it under a second value. Require the contributor of that value.
 *
 * @evidence contracts/testing.md#behavioral-verification The factory stores a real record and decides on it from the environment of the process, which is what a command gives it.
 * @evidence contracts/testing.md#independent-expectations The expected folder follows from the value that the case sets, not from the record.
 * @evidence contracts/testing.md#distinguishing-cases Two loads under one value contrast with one under another, so neither a cache that keeps everything nor one that keeps nothing passes.
 * @evidence contracts/testing.md#execution-ownership The evaluator is supplied, so no process starts. The variable carries the name of the case and is removed again.
 */
export function test_a_stored_lint_config_is_refused_under_another_variable(): void {
  const variable = "STORED_LINT_CONFIG_VARIABLE";
  const root = LintConfigCase.tree({
    "tsconfig.json": "{}\n",
    "lint.config.ts": "export default {};\n",
    "first/entry.txt": "",
    "second/entry.txt": "",
  });
  let evaluations = 0;
  const load = (value: string): string | undefined => {
    process.env[variable] = value;
    return describeLintPlugin(
      LintConfigCase.context(path.join(root, "lint.config.ts")),
      {
        cached: true,
        evaluate: (file) => {
          ++evaluations;
          return {
            dependencies: [LintConfigCase.fileRecord(file)],
            entries: [
              {
                namespace: "demo",
                source: path.join(root, process.env[variable]!),
              },
            ],
            environment: { reads: [variable] },
            value: { rules: {} },
          };
        },
      },
    ).contributors?.[0]?.source;
  };
  try {
    assert.equal(load("first"), path.join(root, "first"));
    assert.equal(load("first"), path.join(root, "first"));
    assert.equal(evaluations, 1, "an unchanged variable costs an evaluation");
    assert.equal(
      load("second"),
      path.join(root, "second"),
      "the first value of the variable answers for the second",
    );
    assert.equal(evaluations, 2);
  } finally {
    delete process.env[variable];
  }
}
