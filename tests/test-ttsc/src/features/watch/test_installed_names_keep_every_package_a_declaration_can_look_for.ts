import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a package is given up only when no installed member can look for it.
 *
 * A watch closed too early loses the rest of a package that is still being
 * written, and no diagnostic tells of it (samchon/ttsc#2595).
 *
 * 1. Ask about packages that a declaration imports, re-exports, references,
 *    augments or requires, by a subpath, in another letter case, through its
 *    manifest's `imports` and through `@types`: each is named. So is a library
 *    replacement. One that only a comment without quotes, a longer name or a
 *    project source mentions is not.
 * 2. Rewrite a member under the same fingerprint, then under another: only the
 *    second is read.
 * 3. Ask with an installed JSX source: every package is named, since the runtime
 *    it imports stands in no text.
 * 4. Take the member away, or make it unreadable: its names go, or every name
 *    stays.
 * 5. Import a mapped name where no manifest maps it: it names no package. Every
 *    name stays where the manifest cannot be read.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scan reads real files and its answers are compared.
 * @evidence contracts/testing.md#independent-expectations The forms in which a declaration can name a module are written out by hand.
 * @evidence contracts/testing.md#distinguishing-cases Every form beside near misses; an equal and a moved fingerprint; a departed and an unreadable member.
 * @evidence contracts/testing.md#execution-ownership In-process over one test-owned folder; nothing is started.
 */
export function test_installed_names_keep_every_package_a_declaration_can_look_for(): void {
  const root = TestProject.tmpdir("ttsc-installed-names-");
  const write = (location: string, text: string): string => {
    const file = path.join(root, location);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
    return file;
  };
  const member = write(
    "node_modules/dep/index.d.ts",
    [
      "// don't take plain for one",
      'import a from "imported";',
      "export * from 'exported/deep/file';",
      '/// <reference types="referenced" />',
      'declare module "@scope/augmented" {}',
      'export type T = import("typed").T | "x";',
      "import r = require(`required`);",
      'import u from "UPPER";',
      'import m from "#mapped";',
      'import l from "longer-name";',
      'import s from "@org/pkg";',
      'import v from "vanilla";',
    ].join("\n"),
  );
  write(
    "node_modules/dep/package.json",
    JSON.stringify({ imports: { "#mapped": "target" } }),
  );
  const source = write("src/main.ts", 'import "project";\n');
  const names = new InstalledNames();
  const ask = (
    asked: string[],
    files: ReadonlyMap<string, string>,
    fingerprint: string,
  ): string[] => [...names.among(asked, files, () => fingerprint)].sort();
  const files = new Map([
    ["member", member],
    ["source", source],
  ]);

  // 1.
  const expected = [
    "imported",
    "exported",
    "referenced",
    "@scope/augmented",
    "typed",
    "required",
    "upper",
    "target",
    "@types/vanilla",
    "@types/org__pkg",
    "@typescript/lib-dom",
  ].sort();
  assert.deepEqual(
    ask(
      [...expected, "plain", "longer", "name", "project", "@types/plain"],
      files,
      "1",
    ),
    expected,
  );

  // 2.
  fs.writeFileSync(member, 'export * from "later";\n', "utf8");
  assert.deepEqual(ask(["imported", "later"], files, "1"), ["imported"]);
  assert.deepEqual(ask(["imported", "later"], files, "2"), ["later"]);

  // 3.
  const component = write("node_modules/ui/index.tsx", "export {};\n");
  assert.deepEqual(
    ask(["later", "runtime"], new Map([["component", component]]), "2"),
    ["later", "runtime"],
  );

  // 4.
  assert.deepEqual(ask(["later"], new Map([["source", source]]), "2"), []);
  fs.rmSync(member);
  assert.deepEqual(ask(["imported", "later"], files, "3"), [
    "imported",
    "later",
  ]);

  // 5.
  const bare = write(
    "node_modules/bare/index.d.ts",
    'import m from "#mapped";',
  );
  const mapped = new Map([["bare", bare]]);
  assert.deepEqual(ask(["target"], mapped, "1"), []);
  fs.mkdirSync(path.join(root, "node_modules", "bare", "package.json"));
  assert.deepEqual(ask(["target"], mapped, "1"), ["target"]);
}
