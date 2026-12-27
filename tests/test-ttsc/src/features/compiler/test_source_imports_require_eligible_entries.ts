import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies only eligible package entries can answer both scans (#3559).
 *
 * 1. Enable and reset type roots while importing a bare builtin and a URI.
 * 2. Give a require call an import-only map and then a matching condition.
 * 3. List either a source or its sibling declaration in a types package.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans consume project options, source text and manifests in a temporary project. Every question is repeated.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go skips URI lookups, falls through unmatched conditions and searches declarations only under @types.
 * @evidence contracts/testing.md#distinguishing-cases Changing just the type roots, export condition or listed index changes whether the compiler is needed.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns all inputs and starts no compiler or watcher.
 */
export function test_source_imports_require_eligible_entries(): void {
  const root = TestProject.createProject({
    "tsconfig.json": JSON.stringify({
      compilerOptions: { typeRoots: ["./types"], types: [] },
    }),
    "main.cts": "",
    "types/fs.d.ts": 'import "../other";',
    "other.ts": "export {};",
    "node_modules/dep/i.d.mts": "export {};",
    "node_modules/@types/dep/index.d.ts": "export {};",
    "node_modules/@types/extra/index.ts": "export {};",
    "node_modules/@types/extra/index.d.ts": "export {};",
  });
  const file = path.join(root, "main.cts");
  const change = { changed: [file], complete: true } as const;
  const joining = new JoiningSourceScan();
  const silent = new SilentImportScan();
  const rules = (...passthrough: string[]) =>
    SourceImports.redirects(
      CompilerProjectSelection.read({ cwd: root, passthrough }),
    );
  const check = (
    text: string,
    member: string,
    options: ReturnType<typeof rules>,
    missing: string,
  ): void => {
    fs.writeFileSync(file, text);
    const members = [file, path.join(root, member)];
    const files = new Map(members.map((name) => [name, name]));
    const read = () =>
      silent.read(
        files,
        () => text,
        () => true,
        undefined,
        options,
      );
    assert.deepEqual(
      [joining.joins(change, members, options), read()],
      [missing !== "", missing],
      "an ineligible entry suppressed a compiler lookup",
    );
    const key = silent.lookupKey;
    assert.equal(joining.joins(change, members, options), false, text);
    assert.equal(read(), missing, text);
    assert.equal(silent.lookupKey, key, text);
  };
  const configured = rules();
  const reset = rules("--typeRoots", "null");
  check('import "fs";', "other.ts", configured, "fs");
  check('import "fs";', "other.ts", reset, "");
  check('import "fs";', "other.ts", configured, "fs");
  check('import "node:fs";', "other.ts", configured, "");

  const manifest = path.join(root, "node_modules", "dep", "package.json");
  for (const condition of ["import", "require"]) {
    fs.writeFileSync(
      manifest,
      JSON.stringify({ exports: { [condition]: "./i.d.mts" } }),
    );
    check(
      'import dep = require("dep");',
      "node_modules/dep/i.d.mts",
      rules("--module", "nodenext"),
      condition === "import" ? "dep" : "",
    );
  }
  for (const index of ["index.ts", "index.d.ts"])
    check(
      'import "extra";',
      "node_modules/@types/extra/" + index,
      rules("--moduleResolution", "bundler"),
      index === "index.ts" ? "extra" : "",
    );
}
