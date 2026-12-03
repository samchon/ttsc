import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { nativeCompilerInputFilesystem } from "../../../../../packages/ttsc/src/compiler/internal/input/nativeCompilerInputFilesystem";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the raw directory reader observes entry metadata on demand.
 *
 * 1. Create two files and consume the first raw entry.
 * 2. Remove the other file and verify its pending metadata query reports absence.
 *    Eager allocation would have retained the second entry's stats.
 *
 * @evidence contracts/testing.md#behavioral-verification The native reader iterates an actual directory. Removal between iterations distinguishes a pending metadata query from prefetched stats.
 * @evidence contracts/testing.md#independent-expectations Both files initially exist. Removing whichever file was not yielded first makes its next lstat fail with ENOENT without depending on directory order.
 * @evidence contracts/testing.md#distinguishing-cases The first entry succeeds with a native byte name. The removed entry fails when consumed. Native digest and link encoding have separate predicate replay cases.
 * @evidence contracts/testing.md#execution-ownership The ttsc unit runner calls the raw reader directly. TestProject owns the temporary directory and no compiler or watcher starts.
 */
export function test_native_input_raw_directory_observes_entries_when_consumed(): void {
  const directory = TestProject.tmpdir("ttsc-raw-directory-");
  for (const name of ["one", "two"])
    fs.writeFileSync(path.join(directory, name), "");
  const entries = nativeCompilerInputFilesystem
    .readdirRaw(directory)
    [Symbol.iterator]();
  const first = entries.next();
  assert.equal(first.done, false);
  assert.ok(Buffer.isBuffer(first.value.name));
  const pending = first.value.name.toString() === "one" ? "two" : "one";
  fs.unlinkSync(path.join(directory, pending));
  assert.throws(() => entries.next(), { code: "ENOENT" });
}
