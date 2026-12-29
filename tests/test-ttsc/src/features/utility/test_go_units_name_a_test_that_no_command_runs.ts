import assert from "node:assert/strict";

import { unlistedGoTests } from "../../../../../config/unlistedGoTests";

/**
 * Verifies that a Go test in a folder no command lists is named, because Go
 * itself passes over it without a word.
 *
 * 1. List one folder alone and another with everything below it.
 * 2. Give tests inside both, below the first, and beside each of them.
 *
 * @evidence contracts/testing.md#behavioral-verification The selector of the Go runner receives authored paths and patterns and answers the paths that stay without a command.
 * @evidence contracts/testing.md#independent-expectations Go documents that a pattern reaches folders below it only with `/...`. The unreached paths are written out.
 * @evidence contracts/testing.md#distinguishing-cases A folder below the one listed alone is not reached. A folder whose name only starts like a listed one is another folder. The folder of a recursive pattern counts itself.
 * @evidence contracts/testing.md#execution-ownership The unit calls the selector in memory. The CI jobs own the Git listing and the Go commands.
 */
export function test_go_units_name_a_test_that_no_command_runs(): void {
  const patterns = ["./lint/plugin", "./lint/tools/..."];
  assert.deepEqual(
    unlistedGoTests(
      [
        "lint/plugin/a_test.go",
        "lint/plugin/nested/b_test.go",
        "lint/pluginhost/c_test.go",
        "lint/tools/d_test.go",
        "lint/tools/codes/deep/e_test.go",
        "lint/toolset/f_test.go",
        "lint/g_test.go",
      ],
      patterns,
    ),
    [
      "lint/plugin/nested/b_test.go",
      "lint/pluginhost/c_test.go",
      "lint/toolset/f_test.go",
      "lint/g_test.go",
    ],
  );
  assert.deepEqual(unlistedGoTests([], patterns), []);

  // A recursive pattern stops at nested go.mod module boundaries.
  assert.deepEqual(
    unlistedGoTests(
      [
        "packages/ttsc/driver/a_test.go",
        "packages/ttsc/shim/ast/b_test.go",
        "packages/ttsc/shim/checker/c_test.go",
        "packages/ttsc/shim/checker/deep/d_test.go",
        "packages/unplugin/test/fixtures/native-transform-producer/e_test.go",
        "packages/unplugin/test/fixtures/native-transform-producer/sub/f_test.go",
      ],
      [
        "./packages/ttsc/...",
        "./packages/ttsc/shim/ast/...",
        "./packages/unplugin/test/fixtures/native-transform-producer",
      ],
      [
        "packages/ttsc",
        "packages/ttsc/shim/ast",
        "packages/ttsc/shim/checker",
        "packages/unplugin/test/fixtures/native-transform-producer",
      ],
    ),
    [
      "packages/ttsc/shim/checker/c_test.go",
      "packages/ttsc/shim/checker/deep/d_test.go",
      "packages/unplugin/test/fixtures/native-transform-producer/sub/f_test.go",
    ],
  );
}
