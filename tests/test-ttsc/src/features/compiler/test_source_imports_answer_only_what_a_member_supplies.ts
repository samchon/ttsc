import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the scan of a source names what the compiler would look up, and that
 * a Program's member answers a name only as the compiler would choose it.
 *
 * A wrong answer keeps the compiler from being asked, and a new import then
 * stays without its report. Every doubt therefore has to end in a question.
 *
 * 1. Read prose, directives and the texts that make the compiler add helpers.
 * 2. Tell a module scope from a script scope, and keep an unreadable one open.
 * 3. Resolve reference paths against members and against files outside them.
 * 4. Answer package entries by the format of the importing file and by the
 *    declarations of a types package.
 * 5. Leave everything open when a response file of arguments cannot be read.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scan reads real sources and manifests, and answers over authored members.
 * @evidence contracts/testing.md#independent-expectations Each answer is a literal of TypeScript-Go's rules for the authored text, manifest and file name.
 * @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in one fact: a word, the kind of source, the package scope, an entry's target or its condition.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts no compiler.
 */
export function test_source_imports_answer_only_what_a_member_supplies(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({ "tsconfig.json": "{}" }),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, text: string): string => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
    return at(name);
  };
  const ledger = new TestFailureLedger();

  // 1. Names of a text.
  const plain = { bindings: [], byFormat: false, effects: [] };
  const helper = { ...plain, effects: ["tslib"] };
  type Helpers = Parameters<typeof SourceImports.read>[1];
  for (const [name, file, text, helpers, expected] of [
    ["quoted prose", "a.ts", 'x with "one" assert "two"', undefined, plain],
    ["a quoted name", "a.ts", 'x from "one"', undefined, { bindings: ["one"] }],
    ["a late export", "a.ts", "let a = 1;\nexport { a };", "auto", helper],
    ["a script", "a.ts", "let a = 1;", "auto", { ...plain, byFormat: true }],
    ["a legacy script", "a.ts", "let a = 1;", "legacy", plain],
    ["an element", "a.tsx", "let a = <b />;", "jsx", helper],
    ["a type test", "a.ts", "let a = <b>c;", "jsx", { byFormat: true }],
  ] as [string, string, string, Helpers, object][])
    ledger.row(name, () => {
      const read = SourceImports.read(write(file, text), helpers);
      assert.deepEqual({ ...read, ...expected }, read);
    });
  ledger.row("directives", () => {
    const file = write(
      "a.ts",
      [
        "/// see the notes",
        '/// <refer path="none" />',
        '/// <reference path="other" />',
        '/// <reference types="node" />',
      ].join("\n"),
    );
    assert.deepEqual(SourceImports.read(file).directives, [
      { kind: "path", name: at("other") },
      { kind: "types", name: "node" },
    ]);
  });

  // 2. The scope of a source.
  for (const [name, manifest, expected] of [
    ["module", '{"type":"module"}', true],
    ["commonjs", '{"type":"commonjs"}', false],
    ["silent", "{}", false],
    ["broken", "{", true],
  ] as const) {
    write(`scopes/${name}/package.json`, manifest);
    ledger.row(`a ${name} scope`, () =>
      assert.equal(
        SourceImports.moduleScope(
          SourceImports.index([]),
          at(`scopes/${name}/main.ts`),
        ),
        expected,
      ),
    );
  }

  // 3. Reference paths.
  const typed = [".ts", ".tsx", ".d.ts"];
  write("refs/shadowed.ts", "");
  for (const [name, member, allowJs, open] of [
    ["listed", "listed.ts", false, undefined],
    ["later", "later.d.ts", false, undefined],
    ["shadowed", "shadowed.tsx", false, [".ts"]],
    ["absent", undefined, false, typed],
    ["absent", undefined, true, [...typed, ".js", ".jsx"]],
    ["exact.ts", "exact.ts", false, undefined],
    ["exact.ts", "exact.ts.ts", false, [""]],
  ] as const)
    ledger.row(`a path to ${name}, allowJs: ${allowJs}`, () => {
      const paths: string[] = [];
      const reference = at(`refs/${name}`);
      assert.deepEqual(
        SourceImports.unresolved(
          [
            { kind: "path", name: reference },
            { kind: "types", name: "node" },
          ],
          SourceImports.index(
            member === undefined ? [] : [at(`refs/${member}`)],
          ),
          { allowJs, test: () => false },
          paths,
        ),
        open === undefined ? ["node"] : [reference, "node"],
      );
      assert.deepEqual(
        paths,
        (open ?? []).map((ending) => reference + ending),
      );
    });

  // 4. Entries of packages.
  const node = { node: true, test: () => false };
  const entry = write("node_modules/dual/index.d.ts", "export {};");
  for (const [scope, condition, rules, expected] of [
    ["module", "import", node, true],
    ["module", "require", node, false],
    ["commonjs", "import", node, false],
    ["commonjs", "require", node, true],
    ["silent", "import", node, true],
    ["silent", "import", { ...node, commonJs: true }, false],
    ["silent", "require", { ...node, commonJs: true }, true],
  ] as const)
    ledger.row(`${condition} of a ${scope} source`, () => {
      write(
        "node_modules/dual/package.json",
        JSON.stringify({ exports: { [condition]: "./index.d.ts" } }),
      );
      assert.equal(
        SourceImports.answered(
          SourceImports.index([entry]),
          "dual",
          at(`scopes/${scope}/main.ts`),
          rules,
          "static",
        ),
        expected,
      );
    });
  const declarations = ["index.d.ts", "module.d.mts", "script.d.cts"].map(
    (name) => write(`node_modules/@types/typed/${name}`, "export {};"),
  );
  for (const [target, expected] of [
    ["./index.d.ts", true],
    ["./index.js", true],
    ["./index", true],
    ["./module.mjs", true],
    ["./script.cjs", true],
    ["./other.d.ts", false],
    ["./index.css", false],
    [{}, false],
    [[], false],
  ] as const)
    ledger.row(`a types package with ${JSON.stringify(target)}`, () => {
      write(
        "node_modules/@types/typed/package.json",
        JSON.stringify({ exports: { ".": target } }),
      );
      const index = SourceImports.index(declarations);
      // The folder beside it is looked at once for both ways to import.
      for (const mode of ["static", undefined] as const)
        assert.equal(
          SourceImports.answered(
            index,
            "typed",
            at("main.ts"),
            undefined,
            mode,
          ),
          expected,
        );
    });
  ledger.row("members that belong to no package", () => {
    const index = SourceImports.index([
      at("node_modules/dual/node_modules"),
      at("node_modules/@scope"),
      at("data.txt"),
    ]);
    for (const name of ["@scope", "@scope/dual", "node_modules"])
      assert.equal(SourceImports.answered(index, name, at("main.ts")), false);
    assert.equal(
      SourceImports.answered(index, at("data.txt"), at("main.ts")),
      true,
    );
    assert.equal(
      SourceImports.answered(index, at("other.txt"), at("main.ts")),
      false,
    );
  });

  // 5. Arguments nobody can read.
  ledger.row("a response file whose option has no value", () => {
    const rules = (text: string) => {
      write("arguments.rsp", text);
      return SourceImports.redirects(
        CompilerProjectSelection.read({
          cwd: root,
          passthrough: ["@arguments.rsp"],
        }),
      );
    };
    const member = write("known.ts", "export {};");
    const ask = (selected: ReturnType<typeof rules>): boolean =>
      SourceImports.answered(
        SourceImports.index([member]),
        at("known"),
        at("main.ts"),
        selected,
      );
    assert.equal(ask(rules("--strict")), true);
    assert.equal(ask(rules("--strict --module")), false);
  });
  ledger.throwIfFailed("a source was read or answered wrongly");
}
