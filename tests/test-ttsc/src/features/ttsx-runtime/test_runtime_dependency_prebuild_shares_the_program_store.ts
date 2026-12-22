import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";

/**
 * Verifies a dependency prebuild worker is told the run's cache root, so it
 * builds into and looks up in the store the program reads.
 *
 * A worker selects its runtime build store from the cache root its manifest
 * names, through the orphan store's parent. The prebuild manifest named none,
 * so a worker of a run on the project-local cache fell back to each
 * dependency's own root: the program then missed every build a worker made and
 * compiled the dependency again, and the worker missed every build the program
 * made.
 *
 * 1. Record the dependency projects a run served, as a run does.
 * 2. Start the prebuild for the next run with the run's store and orphan store.
 * 3. Read the manifest the workers were given: the cache root it names holds the
 *    program's store.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder and starter write the record and the worker manifest; the manifest is read back as a worker reads it.
 * @evidence contracts/testing.md#independent-expectations The store and orphan directories are authored under one cache root by the test, so the expected root is known without the code under test.
 * @evidence contracts/testing.md#distinguishing-cases A manifest without a cache root, or naming another, fails the store comparison.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary run and cache directories and removes them. An inspector option in the worker environment keeps the start from spawning a process.
 */
export async function test_runtime_dependency_prebuild_shares_the_program_store(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-prebuild-store-")),
  );
  try {
    const cacheRoot = path.join(root, "cache");
    const store = path.join(
      cacheRoot,
      SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
    );
    const orphanCacheDir = path.join(
      cacheRoot,
      SourceBuildCacheLayout.ORPHAN_CACHE_DIRNAME,
    );
    const project = path.join(root, "app");
    const config = path.join(project, "tsconfig.json");
    const entry = path.join(project, "main.ts");
    const dependency = path.join(root, "dependency", "tsconfig.json");
    fs.mkdirSync(path.dirname(dependency), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(config, "{}");
    fs.writeFileSync(dependency, "{}");

    const served = path.join(root, "served");
    fs.mkdirSync(served);
    RuntimeDependencyPrebuild.note(served, dependency);
    RuntimeDependencyPrebuild.remember({
      runDirs: [served],
      completed: true,
      store,
      entry,
      tsconfig: config,
      plugins: undefined,
    });

    const runDir = path.join(root, "run");
    fs.mkdirSync(runDir);
    const stop = RuntimeDependencyPrebuild.start({
      runDir,
      store,
      orphanCacheDir,
      entry,
      tsconfig: config,
      projectRoot: project,
      plugins: undefined,
      // The manifest is written, and an inspector option starts no process.
      environment: () => ({ NODE_OPTIONS: "--inspect" }),
    });
    await stop();

    const manifest: unknown = JSON.parse(
      fs.readFileSync(path.join(runDir, "prebuild-manifest.json"), "utf8"),
    );
    const named = (manifest as { orphanCacheDir?: unknown }).orphanCacheDir;
    assert.equal(typeof named, "string", "the worker manifest names a root");
    assert.equal(
      path.join(
        path.dirname(named as string),
        SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
      ),
      store,
      "the root the workers are told holds the program's store",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
