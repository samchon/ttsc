import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies installed sources retain their compiler imports (samchon/ttsc#3560).
 *
 * 1. Give a compiled JavaScript member a project JSX runtime and a pragma.
 *    Change only the options and then only the member.
 * 2. Ask for helpers in external TypeScript and declaration inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification InstalledNames receives successive selections and observed stamps for real files.
 * @evidence contracts/testing.md#independent-expectations Authored compiler options name tslib and a runtime. A source pragma independently names another runtime.
 * @evidence contracts/testing.md#distinguishing-cases The same text is asked under changing options, then a pragma changes under the same options. Declarations receive no emitted helpers.
 * @evidence contracts/testing.md#execution-ownership One in-process owner reads only temporary files.
 */
export function test_installed_names_follow_implicit_imports(): void {
  const root = path.join(
    TestProject.tmpdir("ttsc-implicit-"),
    "node_modules",
    "dep",
  );
  fs.mkdirSync(root, { recursive: true });
  const names = new InstalledNames();
  const packages = [
    "tslib",
    "@types/tslib",
    "ui",
    "@view/js",
    "react",
    "other",
  ];
  const selected = {
    helpers: "auto" as const,
    jsx: "@view/js/jsx-dev-runtime",
    test: () => false,
  };
  let stamp = "1";
  const use = (extension: string, text: string) => {
    const file = path.join(root, "index" + extension);
    fs.writeFileSync(file, text);
    const ask: (
      rules: ReturnType<typeof SourceImports.redirects>,
    ) => Set<string> = names.among.bind(
      names,
      packages,
      new Map([[file, file]]),
      () => stamp,
    );
    return { ask, file };
  };
  const { ask, file } = use(
    ".js",
    "/** @jsxImportSource ui */\nexports.x = 1;",
  );
  assert.deepEqual(
    [...ask(selected)],
    ["tslib", "@types/tslib", "ui", "@view/js"],
    "lost implicit JavaScript packages",
  );
  assert.deepEqual([...ask(undefined)], ["ui"]);
  fs.writeFileSync(file, "/** @jsxRuntime automatic */\nexports.x = 1;");
  stamp = "2";
  assert.deepEqual([...ask(selected)], [
    "tslib",
    "@types/tslib",
    "@view/js",
    "react",
  ]);
  for (const extension of [".ts", ".mts", ".cts"])
    assert.deepEqual([...use(extension, "export {};").ask(selected)], [
      "tslib",
      "@types/tslib",
    ]);
  for (const extension of [".d.ts", ".d.mts", ".d.cts", ".d.css.ts"])
    assert.deepEqual([...use(extension, "export {};").ask(selected)], []);
}
