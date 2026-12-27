import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DependencyBuildGeneration } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildGeneration";
import { MemoizedProjectBuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/MemoizedProjectBuild";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a failed build cannot poison the memo of an earlier source (#3497).
 *
 * 1. Select a root, change it and try to remember the resulting failure.
 * 2. Restore the original content and require a miss for its key.
 * 3. Record a failure on a stable root and require the same thrown object.
 *
 * @evidence contracts/testing.md#behavioral-verification The real memo accepts the predicate from the production root capture and answers the next lookup.
 * @evidence contracts/testing.md#independent-expectations An error observed after a rewrite does not describe the selected bytes. Stable input must replay the original error identity.
 * @evidence contracts/testing.md#distinguishing-cases Equal-size edits exclude size-only checks. A stable failure rules out dropping every failure.
 * @evidence contracts/testing.md#execution-ownership The unit owns its file and memo and supplies thrown values directly without invoking a compiler.
 */
export function test_runtime_root_source_refuses_stale_failures(): void {
  const file = path.join(TestProject.tmpdir("ttsx-root-error-"), "run.ts");
  const memo = new MemoizedProjectBuild<string>();
  fs.writeFileSync(file, "let a = 1;");
  const first = DependencyBuildGeneration.captureRoot(file);
  fs.writeFileSync(file, "let a = 2;");
  const stale = new Error("replayed the error of a different root");
  memo.setError(first.identity, stale, first.held);
  fs.writeFileSync(file, "let a = 1;");
  const retry = DependencyBuildGeneration.captureRoot(file);
  assert.equal(retry.identity, first.identity);
  assert.deepEqual(memo.get(retry.identity), { hit: false });

  const original = new Error("this root failed");
  memo.setError(retry.identity, original, retry.held);
  assert.throws(
    () => memo.get(retry.identity),
    (error) => error === original,
  );
}
