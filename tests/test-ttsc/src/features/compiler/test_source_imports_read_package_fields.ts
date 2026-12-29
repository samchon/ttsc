import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the first package field that names a file decides which listed
 * member answers an import, and that every unclear manifest asks the compiler.
 *
 * A wrong member keeps the old file list, so the named declaration never joins
 * the build. A field that the compiler skips must not cost a question
 * (samchon/ttsc#3653).
 *
 * 1. Install one package with an index and two other declarations.
 * 2. Name them by `typings`, `types` and `main`, alone, together and beside an
 *    empty field or one of another type.
 * 3. List one declaration at a time and require a question for every other.
 * 4. Require a question for `typesVersions`, a folder target, an unreadable
 *    manifest and a file beside the package.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans read the source, the manifest and the candidate files in a temporary project.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's getPackageFile reads typings, types and main in this order, and getPackageJSONPathField skips an empty field and one of another type.
 * @evidence contracts/testing.md#distinguishing-cases Every readable manifest is accepted with the declaration it names and refused with the two others. Each unclear one has the listed member that a readable manifest accepts.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns the filesystem inputs and starts no process.
 */
export function test_source_imports_read_package_fields(): void {
  const root = TestProject.tmpdir("ttsc-package-fields-");
  const file = path.join(root, "main.ts");
  const folder = path.join(root, "node_modules", "dep");
  const manifest = path.join(folder, "package.json");
  const beside = `${folder}.d.ts`;
  const names = ["index", "first", "second"] as const;
  type Name = (typeof names)[number];
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(file, 'import "dep";');
  for (const name of names)
    fs.writeFileSync(path.join(folder, `${name}.d.ts`), "export {};");

  /** Whether both scans ask the compiler while only this member is listed. */
  const asks = (listed: Name): boolean => {
    const members = [file, path.join(folder, `${listed}.d.ts`)];
    const joins = new JoiningSourceScan().joins(
      { changed: [file], complete: true },
      members,
    );
    const silent = new SilentImportScan().read(
      new Map(members.map((member) => [member, member])),
      () => "1",
      () => false,
    );
    assert.equal(silent, joins ? "dep" : "", "the two scans disagree");
    return joins;
  };

  const first = "./first.d.ts";
  const second = "./second.d.ts";
  const ledger = new TestFailureLedger();
  const readable: [fields: object | undefined, entry: Name][] = [
    [undefined, "index"],
    [{}, "index"],
    [{ typings: first }, "first"],
    [{ types: first }, "first"],
    [{ main: first }, "first"],
    [{ typings: first, types: second, main: second }, "first"],
    [{ types: first, main: second }, "first"],
    [{ typings: "", types: first }, "first"],
    [{ types: "", main: first }, "first"],
    [{ typings: null, types: first }, "first"],
    [{ typings: false, types: 0, main: first }, "first"],
    [{ typings: "", types: "", main: "" }, "index"],
    [{ exports: null, types: first }, "first"],
  ];
  for (const [fields, entry] of readable)
    ledger.row(JSON.stringify(fields) ?? "no manifest", () => {
      fs.rmSync(manifest, { force: true });
      if (fields) fs.writeFileSync(manifest, JSON.stringify(fields));
      assert.deepEqual(
        names.filter((name) => !asks(name)),
        [entry],
      );
    });

  for (const text of [
    JSON.stringify({ typesVersions: {}, types: first }),
    JSON.stringify({ typesVersions: { "*": { "*": ["*"] } }, types: first }),
    JSON.stringify({ types: "./" }),
    JSON.stringify({ types: "." }),
    JSON.stringify({ types: [first] }),
    '{"types":',
    "null",
  ])
    ledger.row(text, () => {
      fs.writeFileSync(manifest, text);
      assert.deepEqual(
        names.filter((name) => !asks(name)),
        [],
      );
    });

  ledger.row("a folder in place of the manifest", () => {
    fs.rmSync(manifest);
    fs.mkdirSync(manifest);
    assert.equal(asks("index"), true);
    fs.rmdirSync(manifest);
    assert.equal(asks("index"), false);
  });
  ledger.row("a declaration beside the package", () => {
    fs.writeFileSync(beside, "export {};");
    assert.equal(asks("index"), true);
    fs.rmSync(beside);
    assert.equal(asks("index"), false);
  });
  ledger.throwIfFailed("a package field was misread");
}
