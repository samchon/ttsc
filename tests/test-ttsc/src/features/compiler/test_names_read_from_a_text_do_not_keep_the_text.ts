import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the names a watch keeps of its sources and of installed declarations
 * do not keep the texts they were read from.
 *
 * What a match takes from a text refers into it, so one kept name held its
 * whole file in memory for as long as the watch ran.
 *
 * 1. Write one large text for each form of name that is kept.
 * 2. Read all of them, keep the names and collect garbage: the heap grew by less
 *    than half of one text.
 *
 * @evidence contracts/testing.md#behavioral-verification The production readers take real files, and the heap of the engine is measured while their answers are held.
 * @evidence contracts/testing.md#independent-expectations The names are written out by hand, and the limit follows from the size of one text.
 * @evidence contracts/testing.md#distinguishing-cases A binding, an import for effects, a relative one, both references, a JSX runtime and installed names of three lengths each have a text of their own, so any one that stays exceeds the limit.
 * @evidence contracts/testing.md#execution-ownership In-process over one test-owned folder; nothing else runs between the two measurements, and nothing is started.
 */
export function test_names_read_from_a_text_do_not_keep_the_text(): void {
  const root = TestProject.tmpdir("ttsc-kept-names-");
  const filler = `${"x".repeat(127)}\n`.repeat(SIZE / 128);
  const write = (location: string, text: string): string => {
    const file = path.join(root, location);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${text}\n${filler}`);
    return file;
  };

  // 1.
  const sources = [
    'import a from "@scope/a-bound-package";',
    'import "@scope/a-package-for-effects";',
    'import a from "./a/relative/module";',
    '/// <reference types="a-referenced-package" />',
    '/// <reference path="./a/referenced/file.d.ts" />',
    "/** @jsxImportSource @scope/a-jsx-runtime */",
  ].map((text, index) => write(`source-${index}.ts`, text));
  // The engine lowers short and long names in different ways.
  const installed = new Map(
    INSTALLED.map((name, index) => [
      `member-${index}`,
      write(`node_modules/dep/${index}.d.ts`, `export * from "${name}";`),
    ]),
  );

  // 2.
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const used = (): number => {
    // The engine keeps the text of the last match until the next one.
    /./.exec(".");
    collect();
    return process.memoryUsage().heapUsed;
  };
  const before = used();
  const names = new InstalledNames();
  const ask = (): string[] => [
    ...names.among(
      [...INSTALLED, "@scope/an-absent-package"],
      installed,
      () => "1",
    ),
  ];
  const asked = ask();
  const kept = sources.map((file) => SourceImports.read(file));
  const grown = used() - before;
  assert.ok(grown < SIZE / 2, `${grown} bytes stayed`);

  // The names were still held when the heap was measured.
  assert.deepEqual(asked, INSTALLED);
  assert.deepEqual(
    kept.flatMap(({ bindings, effects, references }) => [
      ...bindings,
      ...effects,
      ...references,
    ]),
    [
      "@scope/a-bound-package",
      "@scope/a-package-for-effects",
      path.join(root, "a/relative/module"),
      "a-referenced-package",
      path.join(root, "a/referenced/file.d.ts"),
      "@scope/a-jsx-runtime/jsx-runtime",
    ],
  );
  assert.deepEqual(ask(), INSTALLED);
}

/** What installed declarations import: a short, a middle and a long name. */
const INSTALLED = [
  "a-short-package",
  "@scope/an-installed-package",
  "@a-scope-with-a-long-name/a-package-whose-name-is-longer-than-one-word",
];

/** Length of one text. */
const SIZE = 1 << 20;
