import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorWatchCompiler } from "../../internal/authorWatchCompiler";

/**
 * Verifies a failed check recovers a newly imported helper file (#3541).
 *
 * 1. Report a global script and enable helper imports by command line.
 * 2. Make the script external and decline the check.
 * 3. Require the independent listing after the truncated failure.
 *
 * @evidence contracts/testing.md#behavioral-verification The resident session reads a project, its arguments and an edit before judging a failed report.
 * @evidence contracts/testing.md#independent-expectations The compiler loader adds tslib to an external module under importHelpers. The old script's list cannot establish the new membership.
 * @evidence contracts/testing.md#distinguishing-cases A failed report with the same last path needs an independent listing. The emit case separately checks the writer order.
 * @evidence contracts/testing.md#execution-ownership This unit owns the temporary files and authors the compiler and host answers in process.
 */
export async function test_joining_source_scan_lists_implicit_helpers(): Promise<void> {
  const watch = authorWatchCompiler();
  const { a, answer, root, runs } = watch;
  try {
    const folder = path.join(root, "node_modules", "tslib");
    const helper = path.join(folder, "index.d.ts");
    fs.mkdirSync(folder);
    fs.writeFileSync(helper, "export {};");
    fs.writeFileSync(a, "const n = 1;");
    const options = {
      emit: false,
      passthrough: ["--importHelpers", "--moduleDetection", "legacy"],
    };
    answer.host = { programFiles: [a] };
    assert.deepEqual((await watch.run(undefined, options)).programFiles, [a]);
    fs.writeFileSync(a, "export const n = 1;");
    answer.host = { declined: true };
    answer.listing = [a, helper];
    const failed = await watch.run({ changed: [a], complete: true }, options);
    assert.deepEqual(
      failed.programFiles,
      [a, helper],
      "the failed report omitted the implicit helper",
    );
    assert.deepEqual(runs, ["check", "list"]);
  } finally {
    await watch.close();
  }
}
