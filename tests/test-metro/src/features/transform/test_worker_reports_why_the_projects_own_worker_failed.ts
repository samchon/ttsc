import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";

import { TestMetroRuntime } from "../../internal/metro-runtime";

/**
 * Verifies a worker transformer of the project that fails to start is replaced
 * by the adapter's own copy, and is reported with its own failure if there is
 * no copy.
 *
 * The adapter looks a worker up from the project first and from itself second.
 * Without a copy it told only that the package is missing, although the project
 * has it, so the user looked for the wrong mistake.
 *
 * 1. Install a worker that throws while it loads, one whose own dependency is
 *    missing, and one that does not export its entry.
 * 2. Ask for the cache key of each and assert the original failure.
 * 3. Give the project a broken package under a name the adapter has too, and
 *    assert that the adapter's own runs, which adds nothing to the key.
 * 4. Ask for a package that nobody has, and assert that it is named as missing.
 *
 * @evidence contracts/testing.md#behavioral-verification The real worker module loads real packages from a temporary project.
 * @evidence contracts/testing.md#independent-expectations The thrown text and the names of the missing packages are authored; the export failure carries Node's documented code.
 * @evidence contracts/testing.md#distinguishing-cases A missing dependency has the same code as a missing worker and differs by its name. A name the adapter has too starts where the others fail.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary packages; no Metro starts.
 */
export async function test_worker_reports_why_the_projects_own_worker_failed(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-metro-broken-worker-");
  TestProject.writeFiles(root, {
    "node_modules/closed-worker/index.js": "exports.transform = () => {};\n",
    "node_modules/closed-worker/package.json": JSON.stringify({
      exports: { "./other": "./index.js" },
      name: "closed-worker",
    }),
    "node_modules/lacking-worker/index.js": 'require("absent-dependency");\n',
    "node_modules/throwing-worker/index.js":
      'throw new Error("the worker cannot start");\n',
    "node_modules/ttsc/index.js":
      'throw new Error("the project has a broken one");\n',
  });
  const worker = await TestMetroRuntime.loadWorker();
  const keyOf = (name: string): unknown =>
    worker.getCacheKey(
      { __ttscMetroOriginalTransformerPath: name },
      { projectRoot: root },
    );
  for (const [name, reason] of [
    ["throwing-worker", /the worker cannot start/],
    ["lacking-worker", /absent-dependency/],
    ["closed-worker", /No "exports" main defined|not exported/],
    ["absent-worker", /absent-worker/],
  ] as const) {
    let failure: unknown;
    try {
      keyOf(name);
    } catch (error) {
      failure = error;
    }
    assert.match(
      String(failure),
      reason,
      `${name} must report why it did not start`,
    );
  }
  assert.equal(keyOf("ttsc"), "", "the adapter's own copy runs");
}
