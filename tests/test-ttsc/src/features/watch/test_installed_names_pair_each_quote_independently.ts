import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a quote in a subpath keeps its package watched (samchon/ttsc#3560).
 *
 * 1. Give a declaration opposing quotes in strings, a template and a mapped
 *    import. Leave the packages empty during the scan.
 * 2. Change only the manifest, then only the declaration. Ask about both old
 *    and new packages at each step.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch reads native files under an installed package and selects among empty sibling packages.
 * @evidence contracts/testing.md#independent-expectations The authored import roots and manifest targets determine each expected set.
 * @evidence contracts/testing.md#distinguishing-cases Each delimiter occurs inside another. The manifest changes with a warm member and the member changes with a warm manifest.
 * @evidence contracts/testing.md#execution-ownership One in-process scan uses temporary files and starts no watcher.
 */
export function test_installed_names_pair_each_quote_independently(): void {
  const root = path.join(TestProject.tmpdir("ttsc-quotes-"), "node_modules");
  const packages = ["wanted", "other", "both", "target", "next", "unused"];
  for (const name of ["dep", ...packages])
    fs.mkdirSync(path.join(root, name), { recursive: true });
  const member = path.join(root, "dep", "index.d.ts");
  const manifest = path.join(root, "dep", "package.json");
  const files = new Map([[member, member]]);
  const names = new InstalledNames();
  const ask = (stamp: string) => [...names.among(packages, files, () => stamp)];
  fs.writeFileSync(
    member,
    [
      `/* ' */ export * from "wanted/it's";`,
      "export * from 'other/a\"b';",
      'export type T = import(`both/a"b\'c`).T;',
      'import "#local/it\'s";',
    ].join("\n"),
  );
  const map = (name: string): void =>
    fs.writeFileSync(
      manifest,
      JSON.stringify({ imports: { "#local/*": `${name}/it's/*` } }),
    );
  map("target");
  assert.deepEqual(
    ask("1"),
    ["wanted", "other", "both", "target"],
    "a subpath quote hid a package",
  );
  map("next");
  assert.deepEqual(ask("1"), ["wanted", "other", "both", "next"]);
  fs.writeFileSync(member, 'import "target/it\'s";');
  assert.deepEqual(ask("2"), ["target"]);
}
