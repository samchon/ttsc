import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";
import { placeRunBundle } from "../../internal/placeRunBundle";

/**
 * Verifies a restore that a file blocks takes its bundle back, so the run can
 * restore again.
 *
 * The bundle is placed before the directories of its outputs. One that stayed
 * would serve half a build, and the next restore never replaces it.
 *
 * 1. Let a file stand where the directory of an output belongs, and restore.
 * 2. Require the file as it was, and no bundle.
 * 3. Remove the file, restore again, and read the output.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained restore runs over a real conflict, and the maintained reader looks for the bundle.
 * @evidence contracts/testing.md#independent-expectations The text of the blocking file and of the output are authored.
 * @evidence contracts/testing.md#distinguishing-cases The two restores differ in the blocking file alone.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one directory of its own; the bundle is released in finally.
 */
export function test_a_blocked_restore_withdraws_its_bundle(): void {
  const run = TestProject.physicalPath(TestProject.tmpdir("blocked-restore-"));
  const blocker = path.join(run, "nested");
  const name = path.join("nested", "main.js");
  const outputs: [string, string][] = [[name, "exports.value = 7;"]];
  fs.writeFileSync(blocker, "preserved blocker");
  try {
    assert.throws(() => placeRunBundle(run, outputs));
    assert.equal(fs.readFileSync(blocker, "utf8"), "preserved blocker");
    assert.equal(RuntimeEmitBundle.open(run), undefined);
    fs.unlinkSync(blocker);
    assert.equal(placeRunBundle(run, outputs), true);
    assert.equal(
      RuntimeEmitBundle.open(run)!.read(path.join(run, name)),
      "exports.value = 7;",
    );
  } finally {
    RuntimeEmitBundle.release();
  }
}
