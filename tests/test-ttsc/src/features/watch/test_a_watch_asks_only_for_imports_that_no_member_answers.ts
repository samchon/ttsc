import assert from "node:assert/strict";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorSilentImports } from "../../internal/authorSilentImports";

/**
 * Verifies the watch asks for a silent import, or for a JSX runtime that no
 * source names, only while no member of the program is its declaration.
 *
 * A question without need costs a compiler start with every build. A member at
 * another entry of the same package answers nothing (samchon/ttsc#2517).
 *
 * 1. Install packages whose manifests make their one member the entry, a subpath
 *    or neither.
 * 2. Report a build of one source per row without a diagnostic.
 * 3. Require one question where no member answers the import, and none where all
 *    are answered.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology reads real sources, configs and manifests, and the authored compiler counts its questions.
 * @evidence contracts/testing.md#independent-expectations Node's and TypeScript's entry rules fix which file each manifest names.
 * @evidence contracts/testing.md#distinguishing-cases Exported, hidden and missing subpaths, an effect and a dynamic import, a source outside the program, and typed beside untyped JSX runtimes.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned directories with recorded subscriptions; the compiler's answer is authored and no process starts.
 */
export async function test_a_watch_asks_only_for_imports_that_no_member_answers(): Promise<void> {
  const { install, installed, open, write } = authorSilentImports();
  install("typed", "index.d.ts");
  install("typed", "jsx-runtime.d.ts");
  install("react", "jsx-runtime.d.ts");
  install("@types", "scope__typed", "index.d.ts");
  // Each has one member, which its manifest makes the entry or does not.
  for (const [name, manifest] of Object.entries({
    "by-condition": { exports: { import: { types: "./d/entry.d.mts" } } },
    "by-exports": {
      exports: { ".": ["./d/entry.mjs"], "./sub": null },
      main: "./other.js",
    },
    "by-main.js": { main: "d/entry" },
    "by-types": { main: "./other.js", types: "./d/entry.d.mts" },
    "by-typings": { main: "./other.js", typings: "./d/entry.d.mts" },
    "sub-exported": {
      exports: { ".": "./other.js", "./sub": "./d/entry.mjs" },
    },
    "sub-only": { main: "./other.js" },
  })) {
    write(path.join(installed, name, "package.json"), JSON.stringify(manifest));
    // An extensionless main can find .d.ts but never .d.mts (#3409).
    install(name, "d", name === "by-main.js" ? "entry.d.ts" : "entry.d.mts");
  }

  const element = "export const value = <a />;\n";
  const rows: [
    name: string,
    asked: boolean,
    compilerOptions: object,
    file: string,
    text: string,
  ][] = [
    ["an import for its effect", true, {}, "main.ts", 'import "untyped";\n'],
    [
      "a dynamic import with a comment",
      true,
      { strict: false },
      "main.ts",
      'export const value = import(/* chunk */ "untyped");\n',
    ],
    ...["by-exports/sub", "sub-exported", "sub-only"].map(
      (specifier): (typeof rows)[number] => [
        `an entry of ${specifier} no member answers`,
        true,
        {},
        "main.ts",
        `import "${specifier}";\n`,
      ],
    ),
    // One of these that asked would show beside the others.
    [
      "entries the members answer",
      false,
      {},
      "main.ts",
      [
        "by-condition",
        "by-exports",
        "by-main.js",
        "by-types",
        "by-typings",
        "sub-exported/sub",
        "sub-only/d/entry.mjs",
      ]
        .map((specifier) => `import "${specifier}";\n`)
        .join(""),
    ],
    [
      "a script outside the Program",
      true,
      { strict: false },
      "main.ts",
      'export * from "../../elsewhere/script.js";\n',
    ],
    [
      "an untyped JSX runtime",
      true,
      { jsx: "react-jsx", jsxImportSource: "untyped", strict: false },
      "main.tsx",
      element,
    ],
    [
      "a development JSX runtime beside the typed one",
      true,
      { jsx: "react-jsxdev", jsxImportSource: "typed", strict: false },
      "main.tsx",
      element,
    ],
    [
      "the default JSX runtime",
      false,
      { jsx: "react-jsx", strict: false },
      "main.tsx",
      element,
    ],
    [
      "imports the members answer",
      false,
      { jsx: "react-jsx", jsxImportSource: "typed", strict: false },
      "main.tsx",
      [
        'import "typed";',
        'import scoped from "@scope/typed";',
        'import * as fs from "node:fs";',
        'import own from "./own.js";',
        "export { fs, own, scoped };",
        "",
      ].join("\n"),
    ],
  ];
  const ledger = new TestFailureLedger();
  for (const [index, [name, asked, ...row]] of rows.entries())
    await ledger.rowAsync(name, async () => {
      const watch = open(`row-${index}`, ...row);
      try {
        assert.deepEqual(await watch.report(), []);
        assert.equal(watch.asked(), asked ? 1 : 0);
      } finally {
        watch.topology.close();
      }
    });
  ledger.throwIfFailed("an answered import was judged wrongly");
}
