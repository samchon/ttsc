import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";
import { placeRunBundle } from "../../internal/placeRunBundle";

/**
 * Verifies a released bundle of a run is held by no descriptor, and that a
 * later read opens it again.
 *
 * A held file keeps the directory of the run in place on Windows, so its
 * cleanup would fail.
 *
 * 1. Read an output, release the bundle, and read it again.
 * 2. Release it, delete its file, and require the next read to miss it.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained reader opens, reads and releases a real file.
 * @evidence contracts/testing.md#independent-expectations The text of the output is authored, and only a reader without a descriptor can miss a deleted file.
 * @evidence contracts/testing.md#distinguishing-cases A read before the release, one after it and one after the file is gone differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one directory of its own; the bundle is released in finally.
 */
export function test_a_released_run_bundle_is_held_by_no_descriptor(): void {
  const run = TestProject.physicalPath(TestProject.tmpdir("released-bundle-"));
  const output = path.join(run, "main.js");
  assert.equal(placeRunBundle(run, [["main.js", "body"]]), true);
  try {
    const bundle = RuntimeEmitBundle.open(run)!;
    assert.equal(bundle.read(output), "body");
    RuntimeEmitBundle.release();
    assert.equal(bundle.read(output), "body", "a later read opens it again");
    RuntimeEmitBundle.release();
    fs.unlinkSync(path.join(run, RuntimeEmitBundle.filename));
    assert.throws(() => bundle.read(output), { code: "ENOENT" });
  } finally {
    RuntimeEmitBundle.release();
  }
}
