import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an exported subpath cannot answer an import of the package root
 * and prevent a watch or pre-emit lookup (samchon/ttsc#3070).
 *
 * 1. Make a declaration a member under several shapes of package exports.
 * 2. Import the root or one public entry. Both scans must ask the compiler exactly
 *    when the member cannot account for that import.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans read the source and manifest and decide whether to ask the compiler.
 * @evidence contracts/testing.md#independent-expectations Each row states whether the literal export names the one declaration for this request.
 * @evidence contracts/testing.md#distinguishing-cases Absent and blocked roots, a wildcard, a named subpath, conditions, an array and a direct target share the same declaration.
 * @evidence contracts/testing.md#execution-ownership In-process units use test-owned files and start no watcher or compiler.
 */
export function test_source_imports_distinguish_root_exports(): void {
  const root = TestProject.tmpdir("ttsc-root-exports-");
  const source = path.join(root, "main.ts");
  const folder = path.join(root, "node_modules", "dep");
  fs.mkdirSync(folder, { recursive: true });
  const member = path.join(folder, "api.d.ts");
  fs.writeFileSync(member, "export {};\n");
  const files = new Map([
    ["source", source],
    ["member", member],
  ]);
  const target = "./api.d.ts";
  for (const [specifier, exports, ask] of [
    ["dep", { "./typed": target }, true],
    ["dep", { "./*": target }, true],
    ["dep", { ".": null, "./typed": target }, true],
    ["dep", { ".": "./other.js", "./typed": target }, true],
    ["dep/typed", { "./typed": target }, false],
    ["dep/other", { "./typed": target }, true],
    ["dep", { ".": { types: target } }, false],
    ["dep", { import: { types: target } }, false],
    ["dep", [target], false],
    ["dep", target, false],
  ] as const) {
    const manifest = JSON.stringify({ exports });
    fs.writeFileSync(path.join(folder, "package.json"), manifest);
    fs.writeFileSync(source, `import "${specifier}";\n`);
    const silent = new SilentImportScan().read(
      files,
      () => "1",
      () => false,
    );
    const joins = new JoiningSourceScan().joins(
      { changed: [source], complete: true },
      [source, member],
    );
    assert.deepEqual(
      { silent, joins },
      { silent: ask ? specifier : "", joins: ask },
      `entry lookup for ${specifier} in ${manifest}`,
    );
  }
}
