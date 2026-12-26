import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { recordReferenceTrace } from "../../internal/recordReferenceTrace";

/**
 * Verifies that an installed package link can redirect declaration imports
 * through a referenced source even with preserveSymlinks (#3354).
 *
 * 1. List a referenced declaration through its installed name.
 * 2. Add an unrelated sibling, then add and remove the redirecting source.
 * 3. Retarget the package link to an identical declaration.
 *
 * @evidence contracts/testing.md#behavioral-verification Trace capture and replay use a real directory link and edited sources.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go getRedirectForResolution tries the physical declaration in node_modules. Only the matching source can emit that declaration.
 * @evidence contracts/testing.md#distinguishing-cases An unrelated edit still permits reuse. Adding or removing the source and moving the link independently invalidate the trace.
 * @evidence contracts/testing.md#execution-ownership This unit supplies the compiler listing and owns the temporary project. It starts no process.
 */
export function test_compilertraceobservations_guard_linked_declarations(): void {
  const declaration = 'export * from "./dep.js";';
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { preserveSymlinks: true },
        files: ["main.ts"],
        references: [{ path: "./lib" }],
      }),
      "main.ts": 'export * from "pkg/dist/api.js";',
      "lib/tsconfig.json": JSON.stringify({
        compilerOptions: { composite: true, rootDir: "src", outDir: "dist" },
        include: ["src"],
      }),
      "lib/src/keep.ts": "export {};",
      "lib/dist/api.d.ts": declaration,
      "lib/dist/dep.d.ts": "export declare const n: number;",
      "other/dist/api.d.ts": declaration,
      "other/dist/dep.d.ts": "export declare const n: number;",
    }),
  );
  const link = path.join(root, "node_modules/pkg");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.join(root, "lib"), link, "junction");
  const api = path.join(link, "dist/api.d.ts");
  const capture = () =>
    recordReferenceTrace(root, api, path.join(link, "dist/dep.d.ts"));
  const before = capture();
  fs.writeFileSync(path.join(root, "lib/src/extra.ts"), "export {};");
  assert.equal(before(), undefined);
  const source = path.join(root, "lib/src/api.ts");
  fs.writeFileSync(source, declaration);
  assert.equal(before(), source, "a linked declaration missed its source");
  const after = capture();
  assert.equal(after(), undefined);
  fs.unlinkSync(source);
  assert.equal(after(), source);
  assert.equal(before(), undefined);
  fs.unlinkSync(link);
  fs.symlinkSync(path.join(root, "other"), link, "junction");
  assert.equal(before(), api);
}
