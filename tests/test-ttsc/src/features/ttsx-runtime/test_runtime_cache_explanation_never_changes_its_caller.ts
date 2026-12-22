import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildExplanation } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildExplanation";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a cache explanation is written only when asked for and that a
 * reader that is gone cannot fail the build it explains.
 *
 * 1. Report one decision with the switch absent, off and on.
 * 2. Report it to a descriptor that is closed and to one that refuses writes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reporter writes to real descriptors.
 * @evidence contracts/testing.md#independent-expectations The whole expected line is written out, with a name outside ASCII.
 * @evidence contracts/testing.md#distinguishing-cases Three states of the switch and two failing descriptors separate silence, output and a dropped failure.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary file and closes every descriptor it opens.
 */
export function test_runtime_cache_explanation_never_changes_its_caller(): void {
  const file = path.join(TestProject.tmpdir("ttsx-explanation-"), "stderr");
  const report = (value: string | undefined, descriptor: number): void =>
    RuntimeBuildExplanation.report(
      { outcome: "reused", project: "source-한글" },
      { TTSC_EXPLAIN_CACHE: value },
      descriptor,
    );
  const output = fs.openSync(file, "w");
  for (const value of [undefined, "0", "1"]) report(value, output);
  fs.closeSync(output);
  // A write that failed later, as a stream reports it, would end this process.
  report("1", output);
  const readonly = fs.openSync(file, "r");
  try {
    report("1", readonly);
  } finally {
    fs.closeSync(readonly);
  }
  assert.equal(
    fs.readFileSync(file, "utf8"),
    'ttsx cache: {"outcome":"reused","project":"source-한글"}\n',
  );
}
