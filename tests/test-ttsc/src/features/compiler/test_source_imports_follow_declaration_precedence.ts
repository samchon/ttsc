import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies declaration specifiers and manifest fields differ (#3542).
 *
 * 1. List a declaration beside an unlisted implementation.
 * 2. Compare a source request and an exact package field.
 * 3. List the implementation or remove it.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans read imports, candidate files and manifests in a temporary project.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's tryAddingExtensions puts implementations first. Its loadFileNameFromPackageJSONField probes a declared file directly.
 * @evidence contracts/testing.md#distinguishing-cases The three declaration families, TSX, a package subpath, types and exports distinguish the origin and order of candidates.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns the filesystem inputs and starts no process.
 */
export function test_source_imports_follow_declaration_precedence(): void {
  const root = TestProject.tmpdir("ttsc-declarations-");
  const file = path.join(root, "main.ts");
  const folder = path.join(root, "node_modules", "dep");
  const manifest = path.join(folder, "package.json");
  fs.mkdirSync(folder, { recursive: true });
  const check = (name: string, member: string, ask: boolean): void => {
    fs.writeFileSync(file, `import "${name}";`);
    const members = [file, member];
    const list = new JoiningSourceScan().joins(
      { changed: [file], complete: true },
      members,
    );
    const names = new SilentImportScan().read(
      new Map(members.map((member) => [member, member])),
      () => "1",
      () => false,
    );
    const request = name.startsWith(".") ? path.resolve(root, name) : name;
    assert.deepEqual(
      [list, names],
      [ask, ask ? request : ""],
      "the declaration hid the first source candidate",
    );
  };
  for (const ext of ["ts", "tsx", "mts", "cts"]) {
    const name = `x.d.${ext === "tsx" ? "ts" : ext}`;
    const relative = `./node_modules/dep/${name}`;
    const declaration = path.join(folder, name);
    const implementation = path.join(folder, `x.${ext}`);
    fs.writeFileSync(declaration, "export {};");
    fs.writeFileSync(implementation, "export {};");
    fs.writeFileSync(manifest, JSON.stringify({ types: `./${name}` }));
    check(relative, declaration, true);
    check(relative, implementation, false);
    check(`dep/${name}`, declaration, true);
    check("dep", declaration, false);
    check("dep", implementation, true);
    fs.writeFileSync(manifest, JSON.stringify({ exports: `./${name}` }));
    check("dep", declaration, false);
    check("dep", implementation, true);
    fs.unlinkSync(implementation);
    check(relative, declaration, false);
  }
}
