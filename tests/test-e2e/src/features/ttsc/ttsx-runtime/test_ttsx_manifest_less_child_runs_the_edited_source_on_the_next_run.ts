import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { E2eProcessTrace } from "../../../../../utils/src/E2eProcessTrace";

/**
 * Verifies a child process that lost the runtime manifest runs the source as it
 * is now on the next run, and leaves no cache behind.
 *
 * Pins samchon/ttsc#1405. A child whose environment drops
 * `TTSX_RUNTIME_MANIFEST` still has the runtime hooks, but no run to share a
 * cache with. Its project builds went to a persistent, shared temp directory
 * keyed only by the tsconfig path, so after the source was edited the child
 * kept running its first build until the temp directory was cleared. Such a
 * child now builds into a directory private to its own process, removed when it
 * exits.
 *
 * 1. Create a project whose entry spawns `node src/child.ts` without the manifest,
 *    and prints what the child printed along with its pid.
 * 2. Run it, edit `src/child.ts`, and run it again.
 * 3. Assert each run prints its own version, and that no private cache directory
 *    of either child remains.
 *
 * @evidence contracts/testing.md#behavioral-verification Two ttsx runs each spawn a Node child with its manifest removed. The v1/v2 output must match the rewrite and neither PID may leave a private cache behind.
 * @evidence contracts/testing.md#independent-expectations The authored versions determine fresh execution, and each child's reported PID plus literal cache prefix identify the private cleanup targets independently of runtime cache state.
 * @evidence contracts/testing.md#distinguishing-cases Two source versions at one path distinguish fresh execution from stale reuse; POSIX denied-traversal alternate-cache reacquisition is owned directly by test_dependency_cache_reacquires_when_cached_root_loses_traversal.
 * @evidence contracts/testing.md#execution-ownership This named E2E entry owns both launcher dispatches under runtime.owner-lifecycle. TestProject supplies prepared binaries, owned fixtures and completed process results.
 * @evidence contracts/e2e.md#necessary-boundary Inherited hooks, manifest removal, real child compilation and child exit drive actual runtime behavior. A standalone cache-key read cannot prove source execution or exit cleanup.
 * @evidence contracts/e2e.md#shared-execution Two launcher and entry pairs share one project. Separate lifetimes prove cross-run source invalidation without recreating package installation.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Child bytes are rewritten before each launch, both synchronous children exit before the private cache directory check, and TestProject owns the fixture.
 * @evidence contracts/e2e.md#preserved-coverage Both version/status assertions and both PID-prefix cleanup checks remain here; the POSIX permission-denial reacquisition case moved to its dedicated test-ttsc unit.
 */
export function test_ttsx_manifest_less_child_runs_the_edited_source_on_the_next_run() {
  const child = (version: string): string =>
    [
      `declare const process: { pid: number };`,
      `const version: string = "${version}";`,
      `console.log(version + ":" + process.pid);`,
      `export {};`,
      ``,
    ].join("\n");
  const root = TestProject.createProject({
    "package.json": JSON.stringify({ name: "manifest-less", private: true }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "commonjs",
        strict: true,
        outDir: "lib",
        types: [],
      },
      include: ["src"],
    }),
    "src/main.ts": [
      `declare const require: (id: string) => any;`,
      `declare const process: { env: Record<string, string | undefined>; execPath: string };`,
      `declare const __dirname: string;`,
      `const { spawnSync } = require(${JSON.stringify(E2eProcessTrace.runtimePath)});`,
      `const path = require("node:path");`,
      `const env = { ...process.env };`,
      `delete env.TTSX_RUNTIME_MANIFEST;`,
      `const result = spawnSync(process.execPath, [path.join(__dirname, "child.ts")], { env, encoding: "utf8" });`,
      `if (result.status !== 0) throw new Error(result.stderr);`,
      `console.log(result.stdout.trim());`,
      `export {};`,
      ``,
    ].join("\n"),
    "src/child.ts": child("v1"),
  });

  const pids: string[] = [];
  for (const version of ["v1", "v2"]) {
    TestProject.writeFiles(root, { "src/child.ts": child(version) });
    const result = TestProject.spawn(
      TestProject.TTSX_BIN,
      ["--cwd", root, "src/main.ts"],
      { cwd: root },
    );
    assert.equal(result.status, 0, result.stderr);
    const [printed, pid] = result.stdout.trim().split(":");
    assert.equal(printed, version);
    pids.push(pid!);
  }

  const parent = path.join(os.tmpdir(), "ttsx-dep");
  const remaining = fs.existsSync(parent) ? fs.readdirSync(parent) : [];
  for (const pid of pids) {
    assert.deepEqual(
      remaining.filter((name) => name.startsWith(`process-${pid}-`)),
      [],
      `the child ${pid} left its private cache behind`,
    );
  }
}
