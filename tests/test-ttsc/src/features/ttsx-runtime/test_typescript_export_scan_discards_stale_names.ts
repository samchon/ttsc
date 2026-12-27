import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { TypeScriptExportScan } from "../../../../../packages/ttsc/src/launcher/internal/runtime/TypeScriptExportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a second barrel sees the current TypeScript exports.
 *
 * A path-only answer survived both a rewrite and a failed scan (#3499).
 *
 * 1. Read the same target twice and count one scan.
 * 2. Change its size, remove it and restore it with a different name.
 * 3. Refuse one reading and recover without another edit.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scan owns file observations, parsing and reuse across requests.
 * @evidence contracts/testing.md#independent-expectations The authored CommonJS assignments supply literal expected names and the reader counts calls.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged and edited targets distinguish reuse from repeated scanning. Recovery after a null reading covers failure replay.
 * @evidence contracts/testing.md#execution-ownership The unit owns temporary files and supplies the scanner's ordinary reader. No module is executed.
 */
export function test_typescript_export_scan_discards_stale_names(): void {
  const { initSync } = createRequire(
    new URL("../../../../../packages/ttsc/package.json", import.meta.url),
  )("cjs-module-lexer") as { initSync(): void };
  initSync();
  const root = TestProject.tmpdir("ttsx-scan-");
  const file = path.join(root, "leaf.cts");
  const scan = new TypeScriptExportScan();
  let reads = 0;
  const names = () =>
    scan.read(file, (target) => {
      ++reads;
      return fs.readFileSync(target, "utf8");
    })?.exports;
  fs.writeFileSync(file, "exports.old = 1;");
  assert.deepEqual(names(), ["old"]);
  assert.deepEqual(names(), ["old"]);
  assert.equal(reads, 1);
  fs.writeFileSync(file, "exports.rewritten = 2;");
  assert.deepEqual(names(), ["rewritten"], "scan kept the old export name");
  assert.equal(reads, 2);
  fs.unlinkSync(file);
  assert.equal(names(), undefined);
  fs.writeFileSync(file, "exports.back = 3;");
  assert.equal(
    scan.read(file, () => null),
    null,
  );
  assert.deepEqual(names(), ["back"]);
  assert.equal(reads, 3);
}
