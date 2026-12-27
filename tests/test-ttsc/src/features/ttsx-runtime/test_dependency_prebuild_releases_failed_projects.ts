import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Worker, parentPort, workerData } from "node:worker_threads";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { installRuntimeHooks } from "../../../../../packages/ttsc/src/launcher/internal/runtime/installRuntimeHooks";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies a failed dependency prebuild releases its lock before the worker
 * tries another project. The program may already need the failed one (#3515).
 *
 * 1. Keep a successful build waiting for publication.
 * 2. Compile a declaration alone, then block a second project's marker.
 * 3. Reacquire each failed request at once and check generation cleanup.
 * 4. Require the successful build to keep its lock until publication.
 *
 * @evidence contracts/testing.md#behavioral-verification The worker's prebuild and publication entries use the real store. Each retry takes the observed producer lock through ordinary admission.
 * @evidence contracts/testing.md#independent-expectations A declaration emits no script. A directory blocks the marker rename. Both failures must leave the earlier success pending and their own locks free.
 * @evidence contracts/testing.md#distinguishing-cases Empty output fails before generation publication. An occupied marker fails at commit. The successful build tests both sides of the deferred handoff.
 * @evidence contracts/testing.md#execution-ownership The unit joins one guarded thread with its own run environment. AuthoredCompiler answers commands in process over a private temporary project.
 */
export async function test_dependency_prebuild_releases_failed_projects(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("prebuild-"));
  const run = path.join(root, "run");
  const cache = path.join(root, "cache");
  const manifest = path.join(run, "prebuild-manifest.json");
  fs.mkdirSync(run);
  fs.writeFileSync(
    manifest,
    JSON.stringify({
      depCacheDir: path.join(run, "deps"),
      emitDir: path.join(run, "prebuild"),
      emittedSources: {},
      orphanCacheDir: path.join(cache, "orphans"),
      plugins: false,
      projectRoot: root,
      rootDir: root,
    }),
  );
  const env = { ...process.env };
  const overrides = [
    "TTSC_CACHE_DIR",
    "TTSC_TSGO_BINARY",
    "TTSC_PLUGIN_DESCRIPTOR_LOAD",
    "TTSX_DISABLE_CACHE",
    "TTSX_RUNTIME_MANIFEST",
    "TTSX_RUNTIME_PREBUILD",
    "TTSX_RUNTIME_RUN_DIR",
  ];
  for (const name of Object.keys(env))
    if (overrides.includes(name.toUpperCase())) delete env[name];
  const thread = new Worker(new URL(import.meta.url), {
    env: {
      ...env,
      TTSC_CACHE_DIR: cache,
      TTSX_RUNTIME_MANIFEST: manifest,
      TTSX_RUNTIME_PREBUILD: "1",
      TTSX_RUNTIME_RUN_DIR: run,
    },
    workerData: import.meta.url,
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
  assert.ok(completed, "prebuild assertions did not complete");
}

async function checkProjects(): Promise<void> {
  const run = process.env.TTSX_RUNTIME_RUN_DIR!;
  const root = path.dirname(run);
  const deps = path.join(run, "deps");
  const store = path.join(root, "cache", "runtime-builds");
  const compiler = new AuthoredCompiler(root);
  const seen = new Set<string>();
  const retained: string[] = [];
  let success = "";
  for (const name of ["good", "empty", "blocked"]) {
    const project = path.join(root, name);
    const config = path.join(project, "tsconfig.json");
    const source = name === "empty" ? "index.d.ts" : "index.ts";
    fs.mkdirSync(project);
    fs.writeFileSync(config, JSON.stringify({ files: [source] }));
    fs.writeFileSync(
      path.join(project, source),
      name === "empty"
        ? "export declare const x: number;"
        : "export const x = 1;",
    );
    let lock = "";
    let generationRoot = "";
    compiler.interfere = (reply) => {
      const locks = fs
        .readdirSync(store)
        .filter((file) => file.endsWith(".lock") && !seen.has(file));
      assert.equal(locks.length, 1);
      seen.add(locks[0]!);
      lock = path.join(store, locks[0]!);
      const key = fs
        .readdirSync(deps)
        .find((file) =>
          fs.existsSync(path.join(deps, file + ".lock", "current")),
        );
      assert.ok(key);
      generationRoot = path.join(deps, key);
      if (name === "blocked") fs.mkdirSync(generationRoot + ".json");
      return reply;
    };
    compiler.settle();
    const build = () =>
      compiler.run(() => installRuntimeHooks.prebuild(config));
    if (name === "good") {
      build();
      assert.ok(lock);
      assert.ok(fs.statSync(generationRoot + ".json").isFile());
      success = lock;
      continue;
    }
    if (name === "empty")
      assert.throws(build, /dependency build produced no output/);
    else {
      assert.throws(build, { syscall: "rename" });
      assert.ok(fs.statSync(generationRoot + ".json").isDirectory());
    }
    assert.ok(lock);
    assert.deepEqual(fs.readdirSync(generationRoot), []);
    const acquired = RuntimeBuildAdmission.tryEnter(lock);
    if (acquired === undefined) retained.push(name);
    else acquired.release();
    assert.equal(RuntimeBuildAdmission.tryEnter(success), undefined);
  }
  await compiler.run(() => installRuntimeHooks.publishPrebuilt());
  const acquired = RuntimeBuildAdmission.tryEnter(success);
  assert.ok(acquired, "successful prebuild retained admission");
  acquired.release();
  assert.equal(
    retained.length,
    0,
    `failed prebuild retained admission for ${retained.join(", ")}`,
  );
}

if (workerData === import.meta.url) {
  await checkProjects();
  parentPort!.postMessage(import.meta.url);
}
