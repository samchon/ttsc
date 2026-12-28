import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a source counts as plain only when its bytes prove that a check
 * reports each of its imports.
 *
 * A watch asks this of every source to spare the reading of its text. A plain
 * source is not read, so a wrong yes hides an import that no diagnostic names
 * (samchon/ttsc#2895).
 *
 * 1. Ask about sources whose imports all bind a name, or that hold none.
 * 2. Ask about each import for effects, each suppression, each source that fills
 *    the buffer, and a missing one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production question reads real files into one buffer, and its answer is compared.
 * @evidence contracts/testing.md#independent-expectations The compiler reports no unresolved import for effects and none behind a suppression, so each answer follows from the text of its row.
 * @evidence contracts/testing.md#distinguishing-cases The word in prose contrasts with an import, and a source one byte below the buffer with one that fills it. The buffer holds an import for effects before each reading, so bytes behind the end are caught.
 * @evidence contracts/testing.md#execution-ownership One unit owns one file in its temporary folder and starts no process.
 */
export function test_a_source_is_plain_only_when_its_bytes_prove_it(): void {
  const root = TestProject.tmpdir("ttsc-plain-source-");
  const file = path.join(root, "source.ts");
  const buffer = Buffer.alloc(256);
  const ledger = new TestFailureLedger();
  for (const [text, plain] of [
    ["", true],
    ['import a from "name";\nexport * from "name";', true],
    ['import("name"); require("name"); import.meta;', true],
    ["// an import, important", true],
    ["import", true],
    [" ".repeat(255), true],
    ['import "name";', false],
    ["import'name';", false],
    ["import\r\n\t`name`;", false],
    ['import /* a */ "name";', false],
    ['import\u00a0"name";', false],
    ['import a from "name";\nimport "name";', false],
    ['// @ts-ignore\nimport a from "name";', false],
    ["/* @ts-nocheck */", false],
    [`${" ".repeat(240)}import "name"`, false],
    [" ".repeat(256), false],
    [`${" ".repeat(300)}import "name"`, false],
  ] as const)
    ledger.row(`${text.length}: ${JSON.stringify(text.trim())}`, () => {
      // What the source before it left behind the end is not part of it.
      buffer.fill('import "name";');
      fs.writeFileSync(file, text);
      assert.equal(SourceImports.plain(file, buffer), plain);
    });
  ledger.row("a missing source", () =>
    assert.equal(
      SourceImports.plain(path.join(root, "missing.ts"), buffer),
      false,
    ),
  );
  ledger.throwIfFailed("sources judged by their bytes");
}
