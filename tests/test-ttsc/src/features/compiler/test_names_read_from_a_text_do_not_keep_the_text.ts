import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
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
 * 3. Read a source with many relative imports: each located name takes less than
 *    twice its characters, since a path the runtime joined refers to every
 *    folder it was joined of (samchon/ttsc#2903).
 * 4. Scan a checked source with 1,000 imports. Stop checking it and require all
 *    names, then resume checking and require the original retention limit again
 *    (samchon/ttsc#2895, samchon/ttsc#3069).
 *
 * @evidence contracts/testing.md#behavioral-verification The production readers take real files, and the heap of the engine is measured while their answers are held.
 * @evidence contracts/testing.md#independent-expectations The names are written out by hand, and the limits follow from the size of one text and from the length of one path.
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
  const ask = (names: InstalledNames): string[] => [
    ...names.among(
      [...INSTALLED, "@scope/an-absent-package"],
      installed,
      () => "1",
    ),
  ];
  // Initialize the readers before measuring the objects each answer retains.
  ask(new InstalledNames());
  sources.forEach((file) => SourceImports.read(file));
  const before = used();
  const names = new InstalledNames();
  const asked = ask(names);
  const kept = sources.map((file) => SourceImports.read(file));
  const grown = used() - before;
  assert.ok(grown < SIZE / 2, `${grown} bytes stayed from source texts`);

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
  assert.deepEqual(ask(names), INSTALLED);

  // 3.
  const folder = path.join(root, "a-folder-of-its-own/".repeat(5));
  const located = Array.from({ length: COUNT }, (_, index) => `at-${index}`);
  fs.mkdirSync(folder, { recursive: true });
  const importer = path.join(folder, "importer.ts");
  fs.writeFileSync(
    importer,
    located.map((name) => `import "./${name}";\n`).join(""),
  );
  const length = path.join(folder, `at-${COUNT}`).length;
  SourceImports.read(importer);
  const start = used();
  const { effects } = SourceImports.read(importer);
  const each = (used() - start) / COUNT;
  assert.ok(each < length * 2, `${each} bytes for ${length} characters`);
  assert.deepEqual(
    effects,
    located.map((name) => path.join(folder, name)),
  );

  // 4.
  const few = located.slice(0, 1_000);
  const checked = path.join(folder, "checked.ts");
  fs.writeFileSync(
    checked,
    few.map((name) => `import { a } from "./${name}";\n`).join(""),
  );
  const files = new Map([["checked", checked]]);
  const scanned = (scan: SilentImportScan, unchecked: boolean): string =>
    scan.read(
      files,
      () => "1",
      () => unchecked,
    );
  const expected = few.map((name) => path.join(folder, name)).sort();
  const warm = new SilentImportScan();
  scanned(warm, false);
  scanned(warm, true);
  scanned(warm, false);
  const scan = new SilentImportScan();
  const empty = used();
  assert.equal(scanned(scan, false), "");
  const left = used() - empty;
  assert.ok(
    left < (few.length * length) / 2,
    `${left} bytes stayed of ${few.length} imports`,
  );
  assert.deepEqual(scanned(scan, true).split("\n"), expected);
  assert.equal(scanned(scan, false), "");
  const resumed = used() - empty;
  assert.ok(
    resumed < (few.length * length) / 2,
    `${resumed} bytes stayed after checking resumed`,
  );
  assert.deepEqual(scanned(scan, true).split("\n"), expected);
}

/** What installed declarations import: a short, a middle and a long name. */
const INSTALLED = [
  "a-short-package",
  "@scope/an-installed-package",
  "@a-scope-with-a-long-name/a-package-whose-name-is-longer-than-one-word",
];

/** Length of one text. */
const SIZE = 1 << 20;

/** Relative imports of one source, enough to outweigh what else the heap holds. */
const COUNT = 5_000;
