import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { detachText } from "../../../../../packages/ttsc/src/internal/detachText";
import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { countCalls } from "../../internal/countCalls";

/**
 * Verifies the names a watch keeps of its sources and of installed declarations
 * do not keep the texts they were read from.
 *
 * What a match takes from a text refers into it, so one kept name held its
 * whole file in memory for as long as the watch ran. A path the runtime joined
 * refers to every folder it was joined of (samchon/ttsc#2903).
 *
 * 1. Copy a part, and require the copy to come from bytes of its own.
 * 2. Read each form of name that is kept, and require every kept name to be what
 *    the copy returned. Names read without a copy have to fail the same check.
 * 3. Count the copies the readers make on their own.
 * 4. Scan a checked source with imports. Stop checking it and require all names,
 *    then resume checking and require that none is kept (samchon/ttsc#2895,
 *    samchon/ttsc#3069).
 *
 * @evidence contracts/testing.md#behavioral-verification The production readers take real files. A copy that marks its result shows which kept text it made, and the state a scan holds between questions is compared as a whole.
 * @evidence contracts/testing.md#independent-expectations The names are written out by hand, and each kept one owes one copy.
 * @evidence contracts/testing.md#distinguishing-cases A binding, an import for effects, a relative one, both references, a JSX runtime and installed names of three lengths are separate kept names. The same check refuses the names of a reader that copies nothing.
 * @evidence contracts/testing.md#execution-ownership A fresh worker counts the copies over one test-owned folder; nothing is started, and no verdict depends on the memory of the process.
 */
export async function test_names_read_from_a_text_do_not_keep_the_text(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.tmpdir("ttsc-kept-names-");
  const write = (location: string, text: string): string => {
    const file = path.join(root, location);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${text}\n`);
    return file;
  };

  // 1.
  assert.equal(detachText("a-näme"), "a-näme");
  assert.equal(
    detachText("part", () => Buffer.from("its bytes")),
    "its bytes",
    "the copy still refers to the text",
  );

  // 2.
  const sources = [
    'import a from "@scope/a-bound-package";',
    'import "@scope/a-package-for-effects";',
    'import a from "./a/relative/module";',
    '/// <reference types="a-referenced-package" />',
    '/// <reference path="./a/referenced/file.d.ts" />',
    "/** @jsxImportSource @scope/a-jsx-runtime */",
  ].map((text, index) => write(`source-${index}.ts`, text));
  const installed = new Map(
    INSTALLED.map((name, index) => [
      `member-${index}`,
      write(`node_modules/dep/${index}.d.ts`, `export * from "${name}";`),
    ]),
  );
  /** Every name the readers keep, in the order of the files. */
  const kept = (detach?: (part: string) => string): string[] => {
    const names = new InstalledNames(detach);
    names.among(["@scope/an-absent-package"], installed, () => "1");
    return [
      ...sources.flatMap((file) => {
        const { bindings, directives, effects, jsx, references } =
          SourceImports.read(file, undefined, detach);
        return [
          ...bindings,
          ...effects,
          ...(directives ?? []).map(({ name }) => name),
          ...references,
          ...(jsx?.standard ?? []),
          ...(jsx?.dev ?? []),
        ];
      }),
      ...[...names["texts"].values()].flatMap((text) => [...text.names]),
    ];
  };
  const expected = [
    "@scope/a-bound-package",
    "@scope/a-package-for-effects",
    path.join(root, "a/relative/module"),
    "a-referenced-package",
    "a-referenced-package",
    path.join(root, "a/referenced/file.d.ts"),
    path.join(root, "a/referenced/file.d.ts"),
    "@scope/a-jsx-runtime/jsx-runtime",
    "@scope/a-jsx-runtime/jsx-runtime",
    "@scope/a-jsx-runtime/jsx-dev-runtime",
    ...INSTALLED,
  ];
  const judge = (names: readonly string[]): void =>
    assert.deepEqual(
      names,
      expected.map((name) => name + COPIED),
      "a kept name refers to its text",
    );
  judge(kept((part) => part + COPIED));
  assert.throws(
    () => judge(kept((part) => part)),
    /a kept name refers to its text/,
  );

  // 3. A directive and a JSX runtime are each kept twice as one copy.
  let read: string[] = [];
  const copies = await countCalls("/detachText.ts", "detachText", () => {
    read = kept();
  });
  assert.deepEqual(read, expected);
  assert.equal(copies, expected.length - 3, "names kept without a copy");
  assert.deepEqual(
    [
      ...new InstalledNames().among(
        [...INSTALLED, "@scope/an-absent-package"],
        installed,
        () => "1",
      ),
    ],
    INSTALLED,
  );

  // 4.
  const few = Array.from({ length: 100 }, (_, index) => `at-${index}`);
  const checked = write(
    "a-folder/checked.ts",
    few.map((name) => `import { a } from "./${name}";`).join("\n"),
  );
  const files = new Map([["checked", checked]]);
  const scan = new SilentImportScan();
  const scanned = (unchecked: boolean): string =>
    scan.read(
      files,
      () => "1",
      () => unchecked,
    );
  const nothingKept = (when: string): void => {
    assert.deepEqual(
      [...scan["sources"].values()],
      [
        {
          file: checked,
          fingerprint: "1",
          imports: undefined,
          key: "checked",
          names: [],
          paths: undefined,
          plain: true,
          silent: false,
        },
      ],
      `imports stayed ${when}`,
    );
    assert.deepEqual(
      [scan["text"], scan.lookupKey, scan.referenceFiles],
      ["", "", []],
    );
  };
  const all = few.map((name) => path.join(root, "a-folder", name)).sort();
  assert.equal(scanned(false), "");
  nothingKept("of a checked source");
  assert.deepEqual(scanned(true).split("\n"), all);
  assert.throws(() => nothingKept("while unchecked"), /imports stayed/);
  assert.equal(scanned(false), "");
  nothingKept("after checking resumed");
  assert.deepEqual(scanned(true).split("\n"), all);
}

/** What installed declarations import: a short, a middle and a long name. */
const INSTALLED = [
  "a-short-package",
  "@scope/an-installed-package",
  "@a-scope-with-a-long-name/a-package-whose-name-is-longer-than-one-word",
];

/** What the marking copy adds to a name. */
const COPIED = "#copied";
