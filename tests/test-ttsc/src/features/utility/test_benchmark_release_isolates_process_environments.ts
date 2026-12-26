import assert from "node:assert/strict";
import path from "node:path";
import { parentPort, Worker, workerData } from "node:worker_threads";

import { TtscBenchmarkPerformanceReleaseInstallation as Installation } from "../../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies host overrides cannot change a paired release measurement (#3319).
 *
 * 1. Give one thread shared cache paths, a compiler override and aliases.
 * 2. Request both variants and check the tool, marker and cache settings.
 * 3. Modify a result and request a fresh environment from the same parent.
 *
 * @evidence contracts/testing.md#behavioral-verification The installation supplies the environments used by commands and watch sessions.
 * @evidence contracts/testing.md#independent-expectations Each variant owns its Go and temporary directories. Both inherit the harness and module download settings.
 * @evidence contracts/testing.md#distinguishing-cases Shared caches, disabled caching and differently cased keys survive a plain copy. A reused object exposes the previous caller's edits.
 * @evidence contracts/testing.md#execution-ownership One guarded thread owns the input environment and disposes its installation under the case's temporary directory.
 */
export async function test_benchmark_release_isolates_process_environments(): Promise<void> {
  const thread = new Worker(new URL(import.meta.url), {
    workerData: import.meta.url,
    env: {
      ...process.env,
      RUNNER_TEMP: TestProject.tmpdir("release-"),
      TTSC_CACHE_DIR: "shared",
      TTSC_GO_CACHE_DIR: "shared",
      TTSC_TSGO_BINARY: "external",
      TTSX_DISABLE_CACHE: "1",
      Ttsc_Go_Binary: "external",
      Ttsx_Binary: "external",
      TTSC_BENCH_RELEASE: "0.41.2",
      Ttsc_Bench_Addition: "external",
      GOMODCACHE: "modules",
      GOCACHEPROG: "external",
      GoCache: "shared",
      GoTmpDir: "shared",
      Temp: "shared",
      Tmp: "shared",
      TmpDir: "shared",
    },
  });
  let completed = false;
  let failure: unknown;
  thread.once("message", (message) => {
    completed = message === import.meta.url;
  });
  thread.once("error", (error) => {
    failure = error;
  });
  const code = await new Promise<number>((resolve) =>
    thread.once("exit", resolve),
  );
  if (failure !== undefined) throw failure;
  assert.equal(code, 0);
  assert.ok(completed);
}

if (workerData === import.meta.url) {
  const installation = new Installation();
  try {
    for (const variant of ["release", "candidate", "release"] as const) {
      const env = installation.environment(variant);
      assert.equal(
        env.TTSC_CACHE_DIR,
        undefined,
        "release inherited host overrides",
      );
      for (const name of [
        "TTSC_GO_CACHE_DIR",
        "TTSC_TSGO_BINARY",
        "TTSX_DISABLE_CACHE",
        "Ttsc_Go_Binary",
        "Ttsx_Binary",
        "GOCACHEPROG",
      ])
        assert.equal(env[name], undefined, name);
      const root = path.join(installation.root, `state-${variant}`);
      const keys = Object.keys(env);
      for (const [name, directory] of Object.entries({
        GOCACHE: "go",
        GOTMPDIR: "gotmp",
        TEMP: "tmp",
        TMP: "tmp",
        TMPDIR: "tmp",
      })) {
        assert.equal(env[name], path.join(root, directory));
        assert.deepEqual(
          keys.filter((key) => key.toUpperCase() === name),
          [name],
        );
      }
      assert.equal(env.Ttsc_Bench_Addition, undefined);
      assert.match(env.TTSC_BENCH_ADDITION!, /probe% = "probe-%-end"/);
      assert.equal(env.TTSC_BENCH_RELEASE, "0.41.2");
      assert.equal(env.GOMODCACHE, "modules");
      env.GOMODCACHE = "changed";
      assert.equal(process.env.TTSC_CACHE_DIR, "shared");
      assert.equal(process.env.GOMODCACHE, "modules");
    }
  } finally {
    installation.dispose();
  }
  parentPort!.postMessage(import.meta.url);
}
