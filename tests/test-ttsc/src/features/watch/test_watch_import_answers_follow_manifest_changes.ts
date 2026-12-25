import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stable member list does not preserve old package exports.
 * A missed target can leave the next import without a watch (samchon/ttsc#3071).
 *
 * 1. Remove and restore a root import while its export moves away from the
 *    only declaration. Keep the same member map across the edits.
 * 2. Restore the export and change it again without editing the source.
 * 3. Ask about two subpaths across a manifest rewrite. One scan must see
 *    one reading, and the next must see the new target.
 *
 * @evidence contracts/testing.md#behavioral-verification The scan and the package index answer from a source and a manifest on disk.
 * @evidence contracts/testing.md#independent-expectations Only api.d.ts is a member. A target of other.d.ts requires the compiler.
 * @evidence contracts/testing.md#distinguishing-cases A returning import, a manifest-only edit and a mid-scan rewrite distinguish the lifetimes.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary folder and starts no watcher or compiler.
 */
export function test_watch_import_answers_follow_manifest_changes(): void {
  const root = TestProject.tmpdir("ttsc-entry-answers-");
  const folder = path.join(root, "node_modules", "dep");
  fs.mkdirSync(folder, { recursive: true });
  const source = path.join(root, "main.ts");
  const member = path.join(folder, "api.d.ts");
  fs.writeFileSync(member, "export {};\n");
  const files = new Map([
    ["source", source],
    ["member", member],
  ]);
  const target = (file: string): void => {
    const exports = { ".": file, "./a": file, "./b": file };
    const manifest = path.join(folder, "package.json");
    fs.writeFileSync(manifest, JSON.stringify({ exports }));
  };
  const scan = new SilentImportScan();
  const read = (stamp: string): string =>
    scan.read(
      files,
      () => stamp,
      () => false,
    );
  const text = 'import "dep";\n';
  target("./api.d.ts");
  fs.writeFileSync(source, text);
  assert.equal(read("first"), "");
  fs.writeFileSync(source, "");
  assert.equal(read("removed"), "");
  target("./other.d.ts");
  fs.writeFileSync(source, text);
  assert.equal(read("restored"), "dep", "retired root answer survived");

  target("./api.d.ts");
  scan.manifestChanged();
  assert.equal(read("restored"), "");
  target("./other.d.ts");
  scan.manifestChanged();
  assert.equal(read("restored"), "dep");

  target("./api.d.ts");
  const batch = SourceImports.index(files.values());
  assert.equal(SourceImports.answered(batch, "dep/a"), true);
  target("./other.d.ts");
  assert.equal(SourceImports.answered(batch, "dep/b"), true);
  const next = SourceImports.index(files.values());
  assert.equal(SourceImports.answered(next, "dep/b"), false);
}
