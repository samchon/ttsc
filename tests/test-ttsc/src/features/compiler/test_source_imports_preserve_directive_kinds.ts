import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a module candidate cannot answer a different directive (#3558).
 *
 * 1. List the implementation and a package beside separate declarations.
 * 2. Vary the directive, case, quotes, suppression and listed member.
 * 3. Change the JSX runtime and its export map on a checked source.
 *
 * @evidence contracts/testing.md#behavioral-verification Both production scans read the authored files and reuse their own prior answers.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go checks an explicit reference literally, searches type roots for types and loads the JSX runtime without a tag.
 * @evidence contracts/testing.md#distinguishing-cases The same names appear as modules, paths, types and libraries. A matching path and an unsuppressed binding need no silent question.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns its temporary project and runs in process.
 */
export function test_source_imports_preserve_directive_kinds(): void {
  const root = TestProject.createProject({
    "main.ts": "",
    "dep.ts": "export {};",
    "dep.d.ts": 'import "./other";',
    "other.ts": "export {};",
    "node_modules/dep/index.ts": "export {};",
    "node_modules/@types/dep/index.d.ts": 'import "../../../other";',
  });
  const source = path.join(root, "main.ts");
  const declaration = path.join(root, "dep.d.ts");
  const members = [
    source,
    path.join(root, "dep.ts"),
    path.join(root, "node_modules", "dep", "index.ts"),
  ];
  const change = { changed: [source], complete: true } as const;
  const joining = new JoiningSourceScan();
  const silent = new SilentImportScan();
  const files = new Map(members.map((file) => [file, file]));
  const binding = 'import x from "missing";';
  for (const [text, unchecked, list, name] of [
    ['import "./dep.d.ts";', true, false, ""],
    ['/// <reference path="./dep.d.ts" />', true, true, declaration],
    ['/// <ReFeReNcE PaTh="./dep.ts" />', true, false, ""],
    [
      '/// <REFERENCE PATH="./a\'b.d.ts" />',
      true,
      true,
      path.join(root, "a'b.d.ts"),
    ],
    ['/// <reference types="dep" />', true, true, "dep"],
    ['/// <reference lib="dep" />', true, true, "dep"],
    ['/// <reference no-default-lib="true" />', true, false, ""],
    [binding, false, true, ""],
    ["// @TS-NOCHECK\n" + binding, false, true, "missing"],
  ] as const) {
    fs.writeFileSync(source, text);
    const read = () =>
      silent.read(
        files,
        () => text,
        () => unchecked,
      );
    assert.deepEqual(
      [joining.joins(change, members), read()],
      [list, name],
      "a module candidate hid a reference directive",
    );
    const key = silent.lookupKey;
    assert.equal(joining.joins(change, members), false, text);
    assert.equal(read(), name, text);
    assert.equal(silent.lookupKey, key, text);
  }
  const view = path.join(root, "view.tsx");
  fs.writeFileSync(view, "export {};");
  const views = new Map([[view, view]]);
  for (const jsx of [
    undefined,
    "ui/jsx-runtime",
    "ui/jsx-dev-runtime",
    undefined,
  ])
    assert.equal(
      silent.read(
        views,
        () => "same",
        () => false,
        jsx,
      ),
      jsx ?? "",
      "the checked source lost its implicit runtime",
    );
  const folder = path.join(root, "node_modules", "ui");
  const member = path.join(folder, "view.d.ts");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(member, "export {};");
  const installed = new Map([
    [view, view],
    [member, member],
  ]);
  for (const entry of ["./view.d.ts", "./other.d.ts", "./view.d.ts"]) {
    fs.writeFileSync(
      path.join(folder, "package.json"),
      JSON.stringify({ exports: { "./jsx-runtime": entry } }),
    );
    silent.manifestChanged();
    assert.equal(
      silent.read(
        installed,
        () => "same",
        () => false,
        "ui/jsx-runtime",
      ),
      entry === "./view.d.ts" ? "" : "ui/jsx-runtime",
    );
  }
}
