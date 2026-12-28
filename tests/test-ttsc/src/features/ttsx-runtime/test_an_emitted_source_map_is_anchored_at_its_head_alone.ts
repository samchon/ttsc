import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a map in the compiler's own form is changed at its head alone, and
 * then says the same as a parsed one.
 *
 * Every served module of a run passes here, and parsing and writing its whole
 * map costs more than the rest of the rewrite (samchon/ttsc#2520).
 *
 * 1. Serve maps in the compiler's form and in other forms, as emitted by the
 *    compiler and as foreign. Both name the source by its URL, and only the
 *    compiler's form keeps the bytes behind its head.
 * 2. Serve one emitted path in both ways by turns, and require each its own form.
 * 3. Serve a map of two sources, and one without extra blanks, which ends in the
 *    same bytes either way.
 *
 * @evidence contracts/testing.md#behavioral-verification inlineServedSourceMap reads map files from disk, and the case decodes the text that it serves.
 * @evidence contracts/testing.md#independent-expectations The blanks behind each authored head cannot survive a parse, so they show which way was taken; the source URLs come from the folder of the case.
 * @evidence contracts/testing.md#distinguishing-cases The compiler's form with and without a root, a quoted name, a missing file, a blank in the sources and another order of the members differ, as do one and two sources.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over map files in a folder of its own; no compiler and no process runs.
 */
export function test_an_emitted_source_map_is_anchored_at_its_head_alone(): void {
  const dir = TestProject.tmpdir("ttsx-anchored-map-");
  const sourceFile = path.join(dir, "src", "lib.ts");
  let file = 0;
  /** The decoded map that the module at `emitted` is served with. */
  const anchored = (
    json: string,
    compilerEmitted: boolean,
    emitted = path.join(dir, `emit-${file++}.js`),
  ): string => {
    fs.writeFileSync(`${emitted}.map`, json);
    const text = inlineServedSourceMap(
      `exports.x = 1;\n//# sourceMappingURL=${path.basename(emitted)}.map`,
      emitted,
      sourceFile,
      undefined,
      compilerEmitted,
    );
    return Buffer.from(
      text.slice(text.lastIndexOf(",") + 1),
      "base64",
    ).toString("utf8");
  };
  const ledger = new TestFailureLedger();
  const url = JSON.stringify(pathToFileURL(sourceFile).href);
  const tail = '"names":[ "a" ],"mappings":"AAAA"}';
  for (const [head, kept] of [
    [
      '"version":3,"file":"lib.js","sourceRoot":"","sources":["../src/lib.ts"],',
      true,
    ],
    ['"version":3,"file":"l\\"b.js","sources":["../src/l\\"b.ts"],', true],
    // Any other form is parsed as a whole.
    ['"version":3,"sourceRoot":"","sources":["../src/lib.ts"],', false],
    ['"version":3,"file":"lib.js","sources":[ "../src/lib.ts"],', false],
    ['"file":"lib.js","version":3,"sources":["../src/lib.ts"],', false],
  ] as const)
    ledger.row(head, () => {
      const json = `{${head}${tail}`;
      const parsed = anchored(json, false);
      const served = anchored(json, true);
      assert.deepEqual(JSON.parse(served), JSON.parse(parsed));
      assert.equal(served.includes(`"sources":[${url}],`), true);
      assert.equal(served.includes("sourceRoot"), false);
      assert.equal(served.endsWith(tail), kept);
    });

  const spaced = `{"version":3,"file":"lib.js","sources":["lib.ts"],${tail}`;
  for (const first of [false, true])
    ledger.row(`one path, first emitted by the compiler: ${first}`, () => {
      const target = path.join(dir, `mode-${first}.js`);
      assert.deepEqual(
        [first, !first, first].map((mode) =>
          anchored(spaced, mode, target).endsWith(tail),
        ),
        [first, !first, first],
      );
    });

  const write = (sources: readonly string[]): string =>
    JSON.stringify({
      version: 3,
      file: "lib.js",
      sourceRoot: "",
      sources,
      names: [],
      mappings: "AAAA",
    });
  ledger.row("two sources keep their own places", () => {
    const pair = ["src/lib.ts", "src/other.ts"];
    const served = JSON.parse(anchored(write(pair), true)) as {
      sources: string[];
    };
    assert.deepEqual(
      served.sources,
      pair.map((name) => pathToFileURL(path.join(dir, name)).href),
    );
  });
  ledger.row("the compiler's own bytes end alike either way", () => {
    const map = write(["../src/lib.ts"]);
    assert.equal(anchored(map, true), anchored(map, false));
  });
  ledger.throwIfFailed("an emitted source map was anchored wrongly");
}
