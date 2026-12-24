import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch reads the modules a source names, and that no text behind
 * the word of an import makes that reading grow faster than the source.
 *
 * The words `from`, `import` and `require` also stand in prose. A pattern that
 * could divide the comments behind such a word in several ways tried every
 * division, and thirty comments stopped the watch for good.
 *
 * 1. Read each form of import, reference and JSX comment, with and without
 *    comments between its parts, and texts that name nothing.
 * 2. Read sources whose word is followed by a long run of comments or blanks and
 *    by no name, within a limit that a repeated reading cannot keep.
 * 3. Ask the bytes alone whether a check reports every import: each import for
 *    effects, each suppression and each source beyond the buffer is denied.
 *
 * @evidence contracts/testing.md#behavioral-verification SourceImports.read answers for real files, and the long sources end it only when it finishes within the limit.
 * @evidence contracts/testing.md#independent-expectations Every list is authored beside its text from the syntax of TypeScript.
 * @evidence contracts/testing.md#distinguishing-cases Imports that bind contrast with those for effects alone, a comment before the name with text behind a closed comment, a reference at the start of a line with one behind code, and comments with blanks and empty lines.
 * @evidence contracts/testing.md#execution-ownership One unit owns one file in its temporary folder and starts no process; the virtual machine only interrupts a reading that does not end.
 */
export function test_source_imports_are_read_whatever_comments_follow_the_word(): void {
  const root = TestProject.tmpdir("ttsc-source-imports-");
  const file = path.join(root, "source.ts");
  const read = (text: string) => {
    fs.writeFileSync(file, text);
    const { bindings, effects, references } = SourceImports.read(file);
    return { bindings, effects, references };
  };

  // 1. What each text names.
  const ledger = new TestFailureLedger();
  const local = path.join(root, "local");
  for (const [text, bindings, effects, references] of [
    ['import a from "./local";', [local], [], []],
    ["export * from '../up';", [path.join(root, "..", "up")], [], []],
    ['import "./local";', [], [local], []],
    ['import"name";', [], ["name"], []],
    ['import("name");', ["name"], [], []],
    ["import ( `name` );", ["name"], [], []],
    ['require\n(\n"name");', ["name"], [], []],
    ['import /* a */ "name";', [], ["name"], []],
    ['import /**//* b **/\n/***/ "name";', [], ["name"], []],
    ['import(/* a */ /* * / */ "name");', ["name"], [], []],
    ['import a from /* "other" */ "name";', ["name"], [], []],
    ['// taken from /* a */ here: */ "name"', [], [], []],
    ['// taken from /* "name"', [], [], []],
    ["import a from \"name';", [], [], []],
    ['  /// <reference path="local" />', [], [], [local]],
    ['\n\r\n\t/// <reference types="name" />', [], [], ["name"]],
    ['x; /// <reference types="name" />', [], [], []],
    ["/** @jsxImportSource name */", [], [], ["name/jsx-runtime"]],
  ] as const)
    ledger.row(JSON.stringify(text), () =>
      assert.deepEqual(read(text), { bindings, effects, references }),
    );

  // 2. Runs that no name ends.
  for (const [name, run] of [
    ["comments", "/* a */\n".repeat(10_000)],
    ["comments side by side", "/**/".repeat(10_000)],
    ["blanks", " ".repeat(1_000_000)],
    ["empty lines", "\n".repeat(1_000_000)],
  ] as const)
    for (const word of ["// taken from ", "import(", "require "])
      ledger.row(`${word}${name}`, () =>
        assert.deepEqual(
          vm.runInNewContext(
            "read()",
            { read: () => read(`${word}${run}x`) },
            { timeout: 30_000 },
          ),
          { bindings: [], effects: [], references: [] },
        ),
      );

  // 3. Which bytes prove that a check reports every import.
  const buffer = Buffer.alloc(256);
  for (const [text, plain] of [
    ["", true],
    ['import a from "name";\nexport * from "name";', true],
    ['import("name"); require("name"); import.meta;', true],
    ["// an import, important", true],
    ["import", true],
    ['import "name";', false],
    ["import'name';", false],
    ["import\r\n\t`name`;", false],
    ['import /* a */ "name";', false],
    ['import\u00a0"name";', false],
    ['import a from "name";\nimport "name";', false],
    ['// @ts-ignore\nimport a from "name";', false],
    ["/* @ts-nocheck */", false],
    [`${" ".repeat(240)}import "name"`, false],
    [" ".repeat(255), true],
    [" ".repeat(256), false],
    [`${" ".repeat(300)}import "name"`, false],
  ] as const)
    ledger.row(`plain, ${text.length}: ${JSON.stringify(text.trim())}`, () => {
      // What the source before it left behind the end is not part of it.
      buffer.fill('import "name";');
      fs.writeFileSync(file, text);
      assert.equal(SourceImports.plain(file, buffer), plain);
    });
  ledger.row("plain: a missing source", () =>
    assert.equal(
      SourceImports.plain(path.join(root, "missing.ts"), buffer),
      false,
    ),
  );
  ledger.throwIfFailed("Imports were read wrongly");
}
