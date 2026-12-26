import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an embedded quote or Unicode separator cannot truncate an
 * import or prevent the watch from looking up its package (#3361).
 *
 * 1. Read declarations and calls with mixed quotes, escapes and continuations.
 * 2. Ask both consumers to look up each name with no matching member.
 * 3. Search a long run of line separators before a directive.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans read actual files. The reference check bounds the production scan with an in-process VM deadline.
 * @evidence contracts/testing.md#independent-expectations The expected module values are literal strings. Only the opening quote can close a name.
 * @evidence contracts/testing.md#distinguishing-cases An ordinary apostrophe differs from an escaped delimiter. A Unicode separator can occur inside a subpath and between source lines.
 * @evidence contracts/testing.md#execution-ownership The unit owns its file and does not run the source or start a process.
 */
export function test_source_imports_follow_their_own_delimiter(): void {
  const root = TestProject.tmpdir("ttsc-delimiters-");
  const file = path.join(root, "main.ts");
  const files = new Map([[file, file]]);
  const change = { changed: [file], complete: true } as const;
  const apostrophe = `import "./O'Brien";`;
  for (const [text, expected, effect] of [
    [apostrophe, path.join(root, "O'Brien"), true],
    [`import 'dep/a"b';`, 'dep/a"b', true],
    ['import "dep/a\\"b";', 'dep/a"b', true],
    ["import('dep/a\\'b');", "dep/a'b", false],
    ["require(`dep/\\u0061`);", "dep/a", false],
    ["import(`dep/a\r\nb`);", "dep/a\nb", false],
    ['import "dep/\\\r\nx";', "dep/x", true],
    ['export * from "dep/a\u2028b";', "dep/a\u2028b", false],
    ['import "dep/a\u2029b";', "dep/a\u2029b", true],
  ] as const) {
    fs.writeFileSync(file, text);
    const source = SourceImports.read(file);
    assert.deepEqual(
      effect ? source.effects : source.bindings,
      [expected],
      text === apostrophe ? "apostrophe ended a double-quoted import" : text,
    );
    assert.equal(new JoiningSourceScan().joins(change, [file]), true, text);
    const silent = new SilentImportScan();
    assert.equal(
      silent.read(
        files,
        () => text,
        () => !effect,
      ),
      expected,
      text,
    );
  }
  fs.writeFileSync(
    file,
    "\u2028\u2029".repeat(100_000) +
      '/// <reference\u2028types="other" />\n/// <reference types="dep" />',
  );
  assert.deepEqual(
    vm.runInNewContext(
      "read()",
      { read: () => SourceImports.read(file).references },
      { timeout: 30_000 },
    ),
    ["dep"],
  );
}
