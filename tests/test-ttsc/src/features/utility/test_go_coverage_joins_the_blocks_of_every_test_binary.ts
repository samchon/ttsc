import assert from "node:assert/strict";

import { readGoCoverage } from "../../../../../config/readGoCoverage";

/**
 * Verifies the Go coverage counts a statement as tested if any test binary ran
 * it, because one package is linked into the tests of many others.
 *
 * 1. Read a block that two binaries hold and only one ran, and blocks that nothing
 *    ran.
 * 2. Require a bridge under its own folder, and neither a helper of a test nor a
 *    generated facade.
 * 3. Refuse a line that is no block and a file of an unknown module.
 *
 * @evidence contracts/testing.md#behavioral-verification The reader of `config/test-go.mjs` gets lines in the form that `go tool covdata textfmt` prints, and its whole answer is compared.
 * @evidence contracts/testing.md#independent-expectations The form is that of Go's coverage profile: place, number of statements, count. Every number is counted by hand.
 * @evidence contracts/testing.md#distinguishing-cases The run that counts comes first or last, a block holds several statements or none, and one owner is a bridge, one its facade and one a test helper.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored lines; no Go command runs.
 */
export function test_go_coverage_joins_the_blocks_of_every_test_binary(): void {
  const first = "github.com/samchon/ttsc/packages/lint/rule/rule.go";
  const bridge = "github.com/microsoft/TypeScript/tsc/shim/vfs/osvfs/shim.go";
  const facade = "github.com/microsoft/typescript-go/shim/ast/facade_gen.go";
  const helper = "github.com/samchon/ttsc/packages/ttsc/test/tool/tool.go";
  assert.deepEqual(
    readGoCoverage(
      [
        "mode: set",
        `${first}:3.10,5.2 2 1`,
        `${first}:7.10,9.2 3 0`,
        `${first}:11.10,12.2 1 0`,
        `${first}:14.10,14.12 0 0`,
        `${bridge}:21.4,22.6 4 0`,
        `${helper}:1.1,2.2 9 0`,
        `${facade}:8.1,9.2 1 0`,
        `${first}:3.10,5.2 2 0`,
        `${first}:11.10,12.2 1 1`,
        "",
      ].join("\n"),
    ),
    {
      "packages/lint/rule": {
        statements: 6,
        missed: [
          { file: "packages/lint/rule/rule.go", line: 7, statements: 3 },
        ],
      },
      "packages/ttsc/bridge/vfs/osvfs": {
        statements: 4,
        missed: [
          {
            file: "packages/ttsc/bridge/vfs/osvfs/shim.go",
            line: 21,
            statements: 4,
          },
        ],
      },
    },
  );
  assert.throws(
    () => readGoCoverage("warning: no data"),
    /Not a coverage block/,
  );
  assert.throws(
    () => readGoCoverage("example.com/other/a.go:1.1,2.2 1 1"),
    /No folder is known for the Go file example\.com\/other\/a\.go/,
  );
}
