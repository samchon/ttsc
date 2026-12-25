import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a sibling's dependency cannot answer a local import (#3073).
 *
 * 1. Give two sibling packages identical imports and one local installation.
 * 2. Ask both scans in each order, then move the installation above both.
 * 3. Repeat with scoped names, declarations and an implicit JSX runtime.
 * 4. Put a different entry in the nearer installation.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans decide whether the compiler must be asked.
 * @evidence contracts/testing.md#independent-expectations Only app can reach its own installation. Both files can reach their shared ancestor.
 * @evidence contracts/testing.md#distinguishing-cases The directory names share a prefix. The second answer can differ from the first even for JSX.
 * @evidence contracts/testing.md#execution-ownership Only test-owned files are read and written. No watcher or compiler starts.
 */
export function test_source_imports_respect_package_ancestry(): void {
  const root = TestProject.tmpdir("ttsc-ancestry-");
  const app = path.join(root, "app");
  const local = path.join(app, "src", "main.tsx");
  const sibling = path.join(root, "app-extra", "src", "main.tsx");
  for (const file of [local, sibling])
    fs.mkdirSync(path.dirname(file), { recursive: true });
  for (const [name, installed, entry, jsx] of [
    ["dep", "dep", "index.d.ts", false],
    ["@org/api", "@org/api", "index.d.ts", false],
    ["@org/api", "@types/org__api", "index.d.ts", false],
    ["ui/jsx-runtime", "ui", "jsx-runtime.d.ts", true],
  ] as const) {
    for (const file of [local, sibling])
      fs.writeFileSync(file, jsx ? "<div />" : `import "${name}";`);
    for (const parent of [app, root]) {
      const member = path.join(parent, "node_modules", installed, entry);
      fs.mkdirSync(path.dirname(member), { recursive: true });
      fs.writeFileSync(member, "export {};");
      for (const sources of [
        [local, sibling],
        [sibling, local],
      ]) {
        const files = [...sources, member];
        const scan = new SilentImportScan();
        const silent = scan.read(
          new Map(files.map((file) => [file, file])),
          () => "first",
          () => jsx,
          jsx ? name : undefined,
        );
        const ask = parent === app;
        assert.equal(silent, ask ? name : "", "sibling package answered");
        assert.equal(
          scan.lookupKey,
          ask ? JSON.stringify([sibling, [name]]) : "",
        );
        if (jsx) continue;
        for (const file of sources) {
          const joins = new JoiningSourceScan().joins(
            { changed: [file], complete: true },
            files,
          );
          assert.equal(joins, ask && file === sibling);
        }
      }
      fs.unlinkSync(member);
    }
  }

  // A root entry in the shared copy cannot prove one in the local copy.
  const near = path.join(app, "node_modules", "dep", "other.d.ts");
  const shared = path.join(root, "node_modules", "dep", "index.d.ts");
  fs.writeFileSync(near, "export {};");
  fs.writeFileSync(shared, "export {};");
  for (const file of [local, sibling]) fs.writeFileSync(file, 'import "dep";');
  const members = [sibling, local, near, shared];
  const scan = new SilentImportScan();
  const missing = scan.read(
    new Map(members.map((file) => [file, file])),
    () => "second",
    () => false,
  );
  assert.equal(missing, "dep");
  assert.equal(scan.lookupKey, JSON.stringify([local, ["dep"]]));
  const change = { changed: [local], complete: true } as const;
  assert.equal(new JoiningSourceScan().joins(change, members), true);
}
