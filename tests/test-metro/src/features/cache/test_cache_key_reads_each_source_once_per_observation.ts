import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  prepareSnapshot,
} from "../../../../../packages/metro/src/core/fingerprint";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that overlapping roots share reads without hiding edits.
 *
 * 1. Count reads of the same file through two references in each key mode.
 * 2. Change its bytes between observations and require a nonce.
 * 3. Compare settled content changes and a new member in both modes.
 *
 * @evidence contracts/testing.md#behavioral-verification Count actual source reads through the filesystem used by the walk and baseline.
 * @evidence contracts/testing.md#independent-expectations A stable key compares two observations of one admitted file.
 * @evidence contracts/testing.md#distinguishing-cases A same-length edit between observations must prevent reuse.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the project and the injected operations delegate to its native filesystem.
 */
export function test_cache_key_reads_each_source_once_per_observation(): void {
  const workspace = fs.realpathSync.native(
    TestProject.tmpdir("metro-key-reads-"),
  );
  const projectRoot = path.join(workspace, "app");
  TestProject.writeFiles(workspace, {
    "app/tsconfig.json": '{"include":["src"],"references":[{"path":"../ui"}]}',
    "ui/tsconfig.json":
      '{"compilerOptions":{"composite":true},"include":["src","../app/src"]}',
    "ui/src/button.ts": "export const b=1;",
    "app/src/a.ts": "export const a=1;",
  });
  const source = path.join(projectRoot, "src", "a.ts");
  prepareSnapshot(projectRoot);
  let reads = 0;
  let change = false;
  const key = (staticKey: boolean) =>
    computeProjectFingerprint({
      projectRoot,
      staticKey,
      inputFilesystem: {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        readFile(file) {
          const bytes = fs.readFileSync(file);
          if (file === source && ++reads === 1 && change)
            fs.writeFileSync(source, "export const a=2;");
          return bytes;
        },
      },
    });
  for (const staticKey of [true, false]) {
    fs.writeFileSync(source, "export const a=1;");
    reads = 0;
    change = false;
    const initial = key(staticKey);
    assert.match(initial, /^[a-f0-9]{64}$/);
    assert.equal(reads, 2);
    reads = 0;
    change = true;
    assert.match(key(staticKey), /^nonce:/);
    change = false;
    const edited = key(staticKey);
    assert.match(edited, /^[a-f0-9]{64}$/);
    assert.equal(edited === initial, staticKey);
    const added = path.join(projectRoot, "src", "added.ts");
    fs.writeFileSync(added, "export {};");
    const expanded = key(staticKey);
    assert.match(expanded, /^[a-f0-9]{64}$/);
    assert.notEqual(expanded, edited);
    fs.unlinkSync(added);
  }
}
