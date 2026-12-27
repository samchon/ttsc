import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a listed file cannot answer a directory import (#3537).
 *
 * 1. Scan a directory request first and after a bare file import.
 * 2. Repeat the edit and then list the index beside the sibling file.
 * 3. Compare unanswered file and directory lookups by the same importer.
 *
 * @evidence contracts/testing.md#behavioral-verification Both scans read the same temporary source. The test observes listing decisions, unanswered imports and lookup identity.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go's normalizePathForCJSResolution and nodeLoadModuleByRelativeName skip the sibling file for a final slash or dot component.
 * @evidence contracts/testing.md#distinguishing-cases Fresh and warm scans distinguish candidate checks from name reuse. A listed index answers only with no manifest redirect.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. It owns its files and starts no host.
 */
export function test_source_imports_keep_directory_requests(): void {
  const root = TestProject.tmpdir("ttsc-directory-request-");
  const main = path.join(root, "main.ts");
  const folder = path.join(root, "feature");
  const sibling = folder + ".ts";
  const index = path.join(folder, "index.ts");
  fs.mkdirSync(folder);
  fs.writeFileSync(sibling, "export {};");
  fs.writeFileSync(index, "export {};");
  const members = Object.freeze([main, sibling]);
  const files = new Map(members.map((file) => [file, file]));
  const change = { changed: [main], complete: true } as const;
  const silent = new SilentImportScan();
  const joining = new JoiningSourceScan();
  const edit = (name: string) => {
    fs.writeFileSync(main, `import "${name}";`);
    return [
      joining.joins(change, members),
      silent.read(
        files,
        () => name,
        () => false,
      ),
    ];
  };
  const directory = folder + path.sep;
  const fresh = edit("./feature/");
  const file = edit("./feature");
  const warm = edit("./feature/");
  assert.deepEqual(
    [fresh, file, warm],
    [
      [true, directory],
      [false, ""],
      [true, directory],
    ],
    "the sibling file answered a directory request",
  );
  assert.deepEqual(edit("./feature/"), [false, directory]);
  for (const name of ["./feature/.", "./feature/child/..", "./feature\\\\"]) {
    assert.deepEqual(edit("./feature"), [false, ""]);
    assert.deepEqual(edit(name), [true, directory], name);
  }
  const listed = [main, sibling, index];
  assert.equal(new JoiningSourceScan().joins(change, listed), false);
  fs.writeFileSync(path.join(folder, "package.json"), '{"types":"./api.ts"}');
  assert.equal(new JoiningSourceScan().joins(change, listed), true);

  edit("./missing");
  const key = silent.lookupKey;
  edit("./missing/");
  assert.notEqual(silent.lookupKey, key);
}
