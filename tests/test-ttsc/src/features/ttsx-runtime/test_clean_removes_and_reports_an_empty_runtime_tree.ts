import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscCompiler } from "../../../../../packages/ttsc/src/TtscCompiler";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies clean removes and reports a runtime tree that holds no run any more.
 *
 * Ended runs leave their parent directories behind. A clean that looked for
 * runs alone would leave them for good.
 *
 * 1. Create the directories of runs, without a run.
 * 2. Clean through the API, and require the tree reported and gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual TtscCompiler.clean runs over real directories.
 * @evidence contracts/testing.md#independent-expectations The reported path is one of the native spellings of the authored directory.
 * @evidence contracts/testing.md#distinguishing-cases The tree is empty; a tree with runs of unknown owners belongs to test_runtime_clean_handler_preserves_unknown_runs_and_removes_explicit_cache.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one project of its own; the environment is supplied, and no process starts.
 */
export function test_clean_removes_and_reports_an_empty_runtime_tree(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"name":"ended-runs","private":true}',
      "tsconfig.json": '{"include":["src"]}',
      "src/main.ts": "export {};\n",
    }),
  );
  const cache = path.join(root, "node_modules", ".cache", "ttsc");
  const runtime = path.join(cache, "ttsx");
  fs.mkdirSync(path.join(runtime, "project"), { recursive: true });
  const spellings = [
    runtime,
    fs.realpathSync(runtime),
    fs.realpathSync.native(runtime),
  ];
  const removed = new TtscCompiler({
    cwd: root,
    env: { TTSC_CACHE_DIR: cache, TTSC_GO_CACHE_DIR: "", GOCACHE: "" },
  }).clean();
  assert.ok(
    removed.some((entry) => spellings.includes(entry)),
    removed.join("\n"),
  );
  assert.equal(fs.existsSync(runtime), false);
}
