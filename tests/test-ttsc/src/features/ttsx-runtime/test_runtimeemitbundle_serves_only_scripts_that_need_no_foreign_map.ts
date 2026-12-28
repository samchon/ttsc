import assert from "node:assert/strict";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored build is served from one file only when no script of it
 * names a source map that lies elsewhere.
 *
 * A served script reads its map from the same file. Any other map has to be
 * looked for on the disk, beside a script that must then be a file as well.
 *
 * 1. Name an inline map, the map of the script itself, and one that is not in the
 *    build.
 * 2. Put blanks or lines behind the name, and mention a map in a comment.
 * 3. Name a map in the middle of a script and at its end, with old line ends.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained archive writes each build, and its inspection says whether one file can serve it.
 * @evidence contracts/testing.md#independent-expectations The directive text and the authored outputs decide each verdict, which is a literal.
 * @evidence contracts/testing.md#distinguishing-cases Inline, own, missing and foreign maps, long and padded names, a comment and a directive behind it, and the place in the script differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over small files of its own; no compiler and no program runs. How a line ends belongs to test_source_map_line_terminators.
 */
export function test_runtimeemitbundle_serves_only_scripts_that_need_no_foreign_map(): void {
  const root = TestProject.tmpdir("bundle-maps-");
  const ledger = new TestFailureLedger();
  const map = "{}";
  let documents = 0;
  const judge = (
    label: string,
    outputs: readonly [string, string][],
    bundleable: boolean,
  ): void =>
    ledger.row(label, () => {
      const document = path.join(root, `${documents++}.emit`);
      RuntimeEmitBundle.archive(
        document,
        outputs.map(([name, text]) => [name, Buffer.from(text)]),
        "owner text",
      );
      assert.equal(RuntimeEmitBundle.inspect(document).bundleable, bundleable);
    });

  for (const [label, url, extra, bundleable] of [
    ["inline", "data:application/json;base64,e30=", [], true],
    ["large inline", "data:application/json," + "a".repeat(9000), [], true],
    ["long external map", "../".repeat(3000) + "other.map", [], false],
    ["trailing space", "missing.map" + " ".repeat(9000), [], false],
    ["trailing lines", "missing.map" + "\r\n".repeat(5000), [], false],
    ["its own", "main.js.map", [["main.js.map", map]], true],
    ["its own, not emitted", "main.js.map", [], false],
    [
      "another beside its own",
      "other.js.map",
      [
        ["main.js.map", map],
        ["other.js.map", map],
      ],
      false,
    ],
  ] as [string, string, [string, string][], boolean][])
    judge(
      label,
      [["main.js", `body;\n//# sourceMappingURL=${url}`], ...extra],
      bundleable,
    );

  // A script can end before any line, and a comment that only mentions the
  // marker names no map.
  for (const [text, bundleable] of [
    ["", true],
    [" \r\n\t\n", true],
    ["/* sourceMappingURL=other.map */", true],
    ["/* sourceMappingURL=a.map */ //# sourceMappingURL=other.map", false],
    ["body;\r//@ sourceMappingURL=other.map\rbody;", true],
    ["body;\r//@ sourceMappingURL=other.map\r", false],
  ] as const)
    judge(JSON.stringify(text), [["main.js", text]], bundleable);
  ledger.throwIfFailed("a source map was judged wrongly");
}
