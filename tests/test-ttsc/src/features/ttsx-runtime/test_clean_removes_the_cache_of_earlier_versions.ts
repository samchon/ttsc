import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies the clean command removes the cache that versions before 0.17 kept
 * for the whole machine.
 *
 * No later version reads that cache, so nothing else would ever free its space.
 *
 * 1. Put plugins below the home of the account, where those versions kept them.
 * 2. Name a cache directory, and require them kept.
 * 3. Clean without one, and require them gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The source dispatcher runs the command over real directories.
 * @evidence contracts/testing.md#independent-expectations The place of the old cache is a literal below the home that the case supplies.
 * @evidence contracts/testing.md#distinguishing-cases The two commands differ in the named cache directory alone.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; the environment and the directories of the account are supplied, and no process starts. Which other caches go belongs to test_ttsccompiler_clean_selects_caches_by_the_effective_environment.
 */
export function test_clean_removes_the_cache_of_earlier_versions(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"name":"upgraded","private":true}',
      "tsconfig.json": '{"include":["src"]}',
      "src/main.ts": "export {};\n",
      "clean-process-home/.cache/ttsc/plugins/old": "",
    }),
  );
  const former = path.join(
    root,
    "clean-process-home",
    ".cache",
    "ttsc",
    "plugins",
  );
  for (const [options, kept] of [
    [["--cache-dir", "named"], true],
    [[], false],
  ] as const) {
    const cleaned = withCapturedTtscCacheCommand(root, [
      "clean",
      "--cwd",
      root,
      ...options,
    ]);
    assert.equal(cleaned.status, 0, cleaned.stderr);
    assert.equal(fs.existsSync(former), kept);
  }
}
