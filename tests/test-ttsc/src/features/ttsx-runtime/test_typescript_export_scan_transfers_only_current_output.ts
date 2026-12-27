import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { TypeScriptExportScan } from "../../../../../packages/ttsc/src/launcher/internal/runtime/TypeScriptExportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a scan transfers only a current small project output.
 *
 * A generated root can change before its load takes the scanned code (#3499).
 *
 * 1. Offer an output, then rewrite or remove the source before loading.
 * 2. Consume a stable output once, preserving its original identity.
 * 3. Check unrelated loads, displacement and both sides of the size limit.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scan receives owned output separately from CommonJS text and transfers it through the runtime load operation.
 * @evidence contracts/testing.md#independent-expectations Literal replacements have different sizes regardless of filesystem clock resolution. The caller retains the offered object for the identity check.
 * @evidence contracts/testing.md#distinguishing-cases A changed path and a removed file cannot transfer. A stable target can transfer only once and only through the matching name.
 * @evidence contracts/testing.md#execution-ownership One local scan and two temporary sources exercise both operations without a compiler or loader process.
 */
export function test_typescript_export_scan_transfers_only_current_output(): void {
  const { initSync } = createRequire(
    new URL("../../../../../packages/ttsc/package.json", import.meta.url),
  )("cjs-module-lexer") as { initSync(): void };
  initSync();
  const root = TestProject.tmpdir("ttsx-scan-load-");
  const file = path.join(root, "leaf.cts");
  const other = path.join(root, "other.cts");
  const scan = new TypeScriptExportScan();
  const prepare = (target: string, source: string) => {
    const output = { source };
    fs.writeFileSync(target, source);
    scan.read(target, (_, offer) => {
      offer(output);
      return "exports.name = 1;";
    });
    return output;
  };
  prepare(file, "export const old = 1;");
  fs.writeFileSync(file, "export const rewritten = 2;");
  assert.equal(scan.take(file), undefined, "scan handed off stale code");
  prepare(file, "export const removed = 0;");
  fs.unlinkSync(file);
  assert.equal(scan.take(file), undefined);

  const limit = 128 * 1024;
  const stable = prepare(file, " ".repeat(limit));
  assert.equal(scan.take(other), undefined);
  assert.equal(scan.take(file), stable);
  assert.equal(scan.take(file), undefined);
  prepare(file, " ".repeat(limit + 1));
  assert.equal(scan.take(file), undefined);
  prepare(file, "export {};");
  const newer = prepare(other, "export const next = 1;");
  assert.equal(scan.take(file), undefined);
  assert.equal(scan.take(other), newer);
}
