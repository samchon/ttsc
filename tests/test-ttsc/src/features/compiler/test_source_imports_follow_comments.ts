import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that comments between import tokens preserve the module (#3074).
 *
 * 1. Separate keywords, parentheses and names with both kinds of comment.
 * 2. Check the watch decision with and without source diagnostics.
 * 3. Ask whether the first edit can add a file and repeat it unchanged.
 * 4. Read past prose and a long run of comments to the next binding.
 *
 * @evidence contracts/testing.md#behavioral-verification The source reader and both scans consume the same written text.
 * @evidence contracts/testing.md#independent-expectations Each row names one absent package. Only the side-effect import is silent when checked.
 * @evidence contracts/testing.md#distinguishing-cases Comments appear on either side of a parenthesis, with CRLF and Unicode line endings. The last source has a second keyword after a miss.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary file and starts no watcher or compiler.
 */
export function test_source_imports_follow_comments(): void {
  const file = path.join(TestProject.tmpdir("ttsc-comments-"), "source.ts");
  const members = new Map([[file, file]]);
  const change = { changed: [file], complete: true } as const;
  for (const [text, effect] of [
    ['import // "other"\r\n "dep";', true],
    ['import /**/// next\n/* a */"dep";', true],
    ['// taken from /*\nimport "dep";\n// */', true],
    ['export * from // next\u2028"dep";', false],
    ['import /* next */ (// a\u2029"dep");', false],
    ['const x = require // next\r(/**/"dep");', false],
  ] as const) {
    fs.writeFileSync(file, text);
    const { bindings, effects } = SourceImports.read(file);
    assert.deepEqual(effects, effect ? ["dep"] : [], "lost side effect");
    assert.deepEqual(bindings, effect ? [] : ["dep"]);
    const scan = new SilentImportScan();
    for (const unchecked of [false, true, false]) {
      const silent = scan.read(
        members,
        () => "unchanged",
        () => unchecked,
      );
      assert.equal(silent, effect || unchecked ? "dep" : "");
    }
    const joining = new JoiningSourceScan();
    assert.equal(joining.joins(change, [file]), true);
    assert.equal(joining.joins(change, [file]), false);
  }
  const comments = "// from //\n".repeat(10_000);
  const prose = "const note = 'from /*';\n";
  fs.writeFileSync(file, `${prose}import ${comments}x from "last";`);
  const last = SourceImports.read(file);
  assert.deepEqual(last.effects, []);
  assert.deepEqual(last.bindings, ["last"]);
}
