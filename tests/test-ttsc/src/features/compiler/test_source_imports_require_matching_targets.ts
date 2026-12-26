import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an unrelated member cannot hide an import lookup (#3409).
 *
 * 1. Supply a member with a matching stem and vary its module family.
 * 2. Switch a package between direct and conditional targets.
 * 3. Give both scans all the targets, then change only the manifest.
 *
 * @evidence contracts/testing.md#behavioral-verification The scans read real sources and package metadata with an authored Program membership.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's tryAddingExtensions separates module families. A condition the scans do not know can select either target.
 * @evidence contracts/testing.md#distinguishing-cases Explicit and implicit extensions, declarations, indexes, nested conditions, arrays and blocked branches test the limits of a member answer.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns its temporary files. No compiler or watcher starts.
 */
export function test_source_imports_require_matching_targets(): void {
  const root = TestProject.tmpdir("ttsc-import-targets-");
  const source = path.join(root, "main.ts");
  const check = (
    name: string,
    members: string[],
    ask: boolean,
    reason: string,
  ): void => {
    fs.writeFileSync(source, `import "${name}";`);
    const files = [source, ...members];
    const silent = new SilentImportScan().read(
      new Map(files.map((file) => [file, file])),
      () => "1",
      () => false,
    );
    const joins = new JoiningSourceScan().joins(
      { changed: [source], complete: true },
      files,
    );
    const specifier = name.startsWith(".") ? path.resolve(root, name) : name;
    assert.deepEqual(
      { silent, joins },
      { silent: ask ? specifier : "", joins: ask },
      reason,
    );
  };
  for (const [request, member, ask] of [
    [".mjs", ".cts", true],
    [".cjs", ".d.mts", true],
    [".js", ".mts", true],
    [".jsx", ".json", true],
    [".json", ".ts", true],
    [".js", "/index.ts", true],
    ["", ".d.mts", true],
    [".cjs", ".cts", false],
    [".mjs", ".d.mts", false],
    [".js", ".ts", false],
    [".jsx", ".tsx", false],
    [".json", ".json", false],
    ["", "/index.ts", false],
  ] as const)
    check(
      `./feature${request}`,
      [path.join(root, `feature${member}`)],
      ask,
      "opposite module extension answered",
    );

  const folder = path.join(root, "node_modules", "dep");
  fs.mkdirSync(folder, { recursive: true });
  const esm = path.join(folder, "esm.d.mts");
  const cjs = path.join(folder, "cjs.cts");
  const branches = { import: "./esm.mjs", require: "./cjs.cjs" };
  for (const [exports, members, ask] of [
    [branches, [cjs], true],
    [{ ".": { node: branches } }, [esm], true],
    [[branches.import, branches.require], [esm], true],
    [branches, [esm, cjs], false],
    [{ ...branches, require: null }, [esm, cjs], true],
    [{ ...branches, import: "./other.mjs" }, [esm, cjs], true],
    [branches.import, [esm], false],
  ] as const) {
    const json = JSON.stringify({ exports });
    fs.writeFileSync(path.join(folder, "package.json"), json);
    check("dep", [...members], ask, json);
  }
}
