import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorWatchCompiler } from "../../internal/authorWatchCompiler";

/**
 * Verifies a failed watch command cannot lose a mapped builtin (#3537).
 *
 * 1. Establish a one-file Program and map fs to a second source.
 * 2. Import fs, decline the resident request and truncate the fallback list.
 * 3. Require an independent listing even though the old prefix matches.
 *
 * @evidence contracts/testing.md#behavioral-verification The resident session checks the failed report against the actual edit and config. The command log and returned files expose the decision.
 * @evidence contracts/testing.md#independent-expectations The written paths assignment selects b.ts. Only the listing includes that file after the failed check.
 * @evidence contracts/testing.md#distinguishing-cases This covers the fresh scan after failure. The workspace emit test covers retained scans before writing.
 * @evidence contracts/testing.md#execution-ownership This exported unit owns a temporary project. The host, check and listing return supplied answers in process.
 */
export async function test_joining_source_scan_rechecks_a_mapped_builtin(): Promise<void> {
  const watch = authorWatchCompiler();
  const { a, b, answer, root, runs } = watch;
  try {
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { paths: { fs: ["./b.ts"] } },
        files: ["a.ts"],
      }),
    );
    answer.host = { programFiles: [a] };
    const first = await watch.run(undefined, { emit: false });
    assert.deepEqual(first.programFiles, [a]);
    fs.writeFileSync(a, 'import "fs";');
    answer.host = { declined: true };
    const failed = await watch.run(
      { changed: [a], complete: true },
      { emit: false },
    );
    assert.deepEqual(
      failed.programFiles,
      [a, b],
      "the failed report lost the mapped builtin",
    );
    assert.deepEqual(runs, ["check", "list"]);
  } finally {
    await watch.close();
  }
}
