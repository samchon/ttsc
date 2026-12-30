import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { readJsoncFile } from "../../../../../packages/ttsc/src/compiler/internal/project/readJsoncFile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a runtime build's directory proof keeps selectable names and the
 * derived source root, and ignores a file the compiler would not select.
 *
 * Recording every directory name rebuilt a project when a note was added beside
 * a source (samchon/ttsc#2154). Reading the project's own options alone missed
 * a JavaScript root under an inherited `allowJs`, or under the one that a
 * `jsconfig.json` implies (samchon/ttsc#2460).
 *
 * 1. Filter one listing under each owner and value of the options that decide:
 *    TypeScript names always stay, a restated option keeps every name.
 * 2. Add that markdown file under a project with no rootDir, then a source in a
 *    folder below whose name begins with two dots, and assert the derived
 *    source root is unchanged.
 * 3. Move the root with a sibling directory, and with a script that only a
 *    `jsconfig.json` selects.
 *
 * @evidence contracts/testing.md#behavioral-verification The production filter and root walk read a temporary project.
 * @evidence contracts/testing.md#independent-expectations Selectable extensions and the common directory of the selected files are the expected answers, taken from the config the fixture writes.
 * @evidence contracts/testing.md#distinguishing-cases Inherited, own, reset and restated options, an unmatched file, and a matching file that changes the common directory are separate.
 * @evidence contracts/testing.md#execution-ownership In-process over one temporary project. No compiler starts.
 */
export function test_compiler_root_names_skip_unmatched_files(): void {
  const root = TestProject.tmpdir("ttsx-root-names-");
  const at = (name: string): string => path.join(root, name);
  TestProject.writeFiles(root, {
    "src/main.ts": "export const value = 1;\n",
    "src/notes.md": "note\n",
    "src/..shared/inner.ts": "export const inner = 1;\n",
    "other/extra.ts": "export const extra = 1;\n",
    "scripts/run.js": "",
  });
  const config = at("tsconfig.json");
  const base = at("base.json");
  const author = (file: string, value: object): void =>
    fs.writeFileSync(file, JSON.stringify(value));
  const ledger = new TestFailureLedger();

  const names = ["a.ts", "a.tsx", "a.mts", "a.cts", "a.D.TS", "a.md"];
  const scripts = ["b.js", "b.jsx", "b.mjs", "b.cjs"];
  const selected = (
    inherited: object,
    own: object = {},
    args: string[] = [],
  ): string => {
    author(base, inherited);
    author(config, { include: ["src"], ...own });
    const kept = CompilerRootNames.select(
      [...names, ...scripts, "c.json"],
      CompilerRootNames.extensions([base, config], args),
    );
    const kinds = [
      scripts.every((name) => kept.includes(name)) ? "js" : "",
      kept.includes("c.json") ? "json" : "",
      kept.includes("a.md") ? "all" : "",
    ].filter((kind) => kind !== "");
    assert.deepEqual(
      kept.filter((name) => /\.[cm]?tsx?$/i.test(name)),
      names.slice(0, -1),
    );
    assert.equal(
      kept.length,
      names.length -
        (kinds.includes("all") ? 0 : 1) +
        (kinds.includes("js") ? scripts.length : 0) +
        (kinds.includes("json") ? 1 : 0),
    );
    return kinds.join(" ");
  };
  const options = (compilerOptions: object) => ({ compilerOptions });
  const json = { include: ["src", "src/*.json"] };
  for (const [expected, inherited, own, args] of [
    ["", {}],
    ["js", options({ allowJs: true })],
    ["js", {}, options({ allowJs: true })],
    ["js", options({ checkJs: true })],
    ["", options({ allowJs: true }), options({ allowJs: false })],
    ["", options({ checkJs: true }), options({ allowJs: false })],
    ["", options({ allowJs: "true" })],
    ["json", options({ resolveJsonModule: true })],
    ["json", {}, json],
    ["", json, {}],
    ["", options({ resolveJsonModule: false }), json],
    ["js json all", {}, {}, ["--allowJs", "true"]],
    ["js json all", {}, {}, ["-CHECKJS=true"]],
    ["js json all", {}, {}, ["--resolveJsonModule"]],
    ["", {}, {}, ["--allowJsx", "allowJs"]],
  ] as [string, object, object?, string[]?][])
    ledger.row(JSON.stringify([inherited, own, args]), () =>
      assert.equal(selected(inherited, own, args), expected),
    );

  // The compiler allows JavaScript in each config named `jsconfig.json`.
  for (const [expected, ...chain] of [
    [true, ["jsconfig.json", {}]],
    [true, ["jsconfig.json", { checkJs: false }]],
    [false, ["jsconfig.json", { allowJs: false }]],
    [true, ["jsconfig.json", { allowJs: null }]],
    [false, ["base.json", {}], ["jsconfig.json", { allowJs: null }]],
    [true, ["base.json", { allowJs: false }], ["jsconfig.json", {}]],
    [true, ["jsconfig.json", {}], ["tsconfig.json", {}]],
    [false, ["jsconfig.json", {}], ["tsconfig.json", { allowJs: false }]],
    [false, ["jsconfig.base.json", {}]],
  ] as [boolean, ...[string, object][]][])
    ledger.row(JSON.stringify(chain), () => {
      for (const [name, compilerOptions] of chain)
        author(at(name), { compilerOptions, include: ["src"] });
      assert.equal(
        CompilerRootNames.extensions(chain.map(([name]) => at(name)))?.includes(
          ".js",
        ),
        expected,
      );
    });
  ledger.row("a config that cannot be read", () => {
    fs.writeFileSync(base, "{");
    author(config, { include: ["src"] });
    assert.equal(CompilerRootNames.extensions([base, config]), undefined);
  });
  ledger.row("no config", () =>
    assert.equal(CompilerRootNames.extensions([]), undefined),
  );

  const sourceRoot = (chain: string[]) =>
    CompilerRootNames.sourceRoot(chain, readJsoncFile);
  for (const [compilerOptions, expected] of [
    [{ rootDir: "src" }, undefined],
    [{ composite: true }, undefined],
    [{ composite: false }, at("src")],
  ] as const)
    ledger.row(`the root under ${JSON.stringify(compilerOptions)}`, () => {
      author(base, { compilerOptions });
      author(config, { include: ["src"] });
      assert.equal(sourceRoot([base, config]), expected);
    });
  // `src` holds the note as well. No wildcard enters a hidden folder, so the
  // pattern names it.
  const hidden = "src/..shared/*";
  for (const [include, expected] of [
    [["src"], at("src")],
    [["src", hidden], at("src")],
    [[hidden, "src"], at("src")],
    [[hidden], at("src/..shared")],
    [["src", "other"], root],
    [["src", "scripts"], at("src")],
  ] as const)
    ledger.row(`the root of ${include.join()}`, () => {
      author(config, { include });
      assert.equal(sourceRoot([config]), expected);
    });
  ledger.row("a note beside the only source", () => {
    author(config, { include: ["other"] });
    const before = sourceRoot([config]);
    fs.writeFileSync(at("other/notes.md"), "note\n");
    fs.writeFileSync(at("notes.md"), "note\n");
    assert.equal(sourceRoot([config]), before);
    assert.equal(before, at("other"));
  });
  ledger.row("a script under jsconfig.json", () => {
    author(at("jsconfig.json"), { include: ["src", "scripts"] });
    assert.equal(sourceRoot([at("jsconfig.json")]), root);
  });
  ledger.throwIfFailed("A directory proof kept the wrong names or root");
}
