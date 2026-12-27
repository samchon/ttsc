import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a project runtime cannot hide a per-file JSX import (#3410).
 *
 * 1. Give the project both React runtimes and a source with its own pragma.
 * 2. Change the JSX mode without rewriting the source, then add declarations.
 * 3. Check pre-emit membership with only the standard entry and with both.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans read a temporary source. The silent scan receives the project runtime and changes policy with one fingerprint.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's GetJSXRuntimeImport chooses the development suffix only in react-jsxdev. Its file loader includes JavaScript and TSX.
 * @evidence contracts/testing.md#distinguishing-cases A matching project runtime, a missing custom runtime and only one custom entry distinguish mode and source. A suppression also makes a checked file silent.
 * @evidence contracts/testing.md#execution-ownership This unit owns all files and calls both scans without a watcher or compiler.
 */
export function test_source_imports_follow_jsx_pragmas(): void {
  const root = TestProject.tmpdir("ttsc-import-jsx-");
  const member = (name: string): string => {
    const file = path.join(root, "node_modules", `${name}.d.ts`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export {};");
    return file;
  };
  const standard = "react/jsx-runtime";
  const dev = "react/jsx-dev-runtime";
  const runtime = "custom/jsx-runtime";
  const development = "custom/jsx-dev-runtime";
  const global = [member(standard), member(dev)];
  const own = member(runtime);
  const ownDev = member(development);
  const members = (files: string[]) =>
    new Map(files.map((file) => [file, file]));
  const text = "/** @jsxImportSource custom */\nexport const view = 1;";
  for (const ext of ["tsx", "jsx", "js", "cjs", "mjs"]) {
    const file = path.join(root, `source.${ext}`);
    fs.writeFileSync(file, text);
    const scan = new SilentImportScan();
    const files = members([file, ...global]);
    const read = (
      jsx: string,
      inputs = files,
      key = "initial",
      unchecked = true,
    ): string =>
      scan.read(
        inputs,
        () => key,
        () => unchecked,
        jsx,
      );
    assert.equal(read(standard), runtime, "custom JSX source was ignored");
    assert.equal(read(dev), development);
    assert.equal(read(standard), runtime);
    const partial = [file, ...global, own];
    const both = [...partial, ownDev];
    const one = members(partial);
    assert.equal(read(standard, one), "");
    assert.equal(read(dev, one), development);
    assert.equal(read(dev, members(both)), "");

    const joining = new JoiningSourceScan();
    const change = { changed: [file], complete: true } as const;
    assert.equal(joining.joins(change, partial), true);
    fs.writeFileSync(file, `${text}\nexport const n = 2;`);
    assert.equal(joining.joins(change, partial), false);
    assert.equal(new JoiningSourceScan().joins(change, both), false);

    fs.writeFileSync(file, "// @ts-nocheck\n/** @JSXIMPORTSOURCE custom */");
    assert.equal(read(dev, files, "suppressed", false), development);
    fs.writeFileSync(file, text);
    assert.equal(read(dev, files, "checked", false), development);
    assert.equal(read(dev, files, "checked", true), development);
  }
  const file = path.join(root, "automatic.tsx");
  fs.writeFileSync(file, "/** @jsxRuntime automatic */");
  assert.equal(
    new SilentImportScan().read(
      members([file]),
      () => "automatic",
      () => true,
    ),
    standard,
  );
}
