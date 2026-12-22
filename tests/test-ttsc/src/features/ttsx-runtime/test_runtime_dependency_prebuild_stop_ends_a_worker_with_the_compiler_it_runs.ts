import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";

/**
 * Verifies stopping the ttsx dependency prebuild also ends the compiler each
 * worker runs (#2043).
 *
 * A prebuild worker runs the compiler as its own child, synchronously. Stopping
 * only the worker's own process left that compiler running on POSIX, writing
 * into the run directory the launcher removes next.
 *
 * 1. Record a served dependency project and start the next run's prebuild, whose
 *    worker environment preloads a module that runs a long-lived child with
 *    `spawnSync`, as the worker runs the compiler; wait for its pid.
 * 2. Stop the prebuild while the worker waits on that child.
 * 3. Require the child to end well before its own lifetime would.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder and starter launch a real worker under the environment the program gives it, and the stop it returns ends it; the child's liveness is asked of the operating system.
 * @evidence contracts/testing.md#independent-expectations The child sleeps a minute of its own accord, so only the stop can end it within the deadline.
 * @evidence contracts/testing.md#distinguishing-cases Signalling the worker alone leaves the POSIX child alive past the deadline; on Windows the job object ends it either way, so this pins the behaviour there.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary run, store and preload, and finally kills a surviving child and removes the tree.
 */
export async function test_runtime_dependency_prebuild_stop_ends_a_worker_with_the_compiler_it_runs(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-prebuild-stop-")),
  );
  let compiler: number | undefined;
  try {
    const cacheRoot = path.join(root, "cache");
    const store = path.join(
      cacheRoot,
      SourceBuildCacheLayout.RUNTIME_BUILD_CACHE_DIRNAME,
    );
    const project = path.join(root, "app");
    const config = path.join(project, "tsconfig.json");
    const entry = path.join(project, "main.ts");
    const dependency = path.join(root, "dependency", "tsconfig.json");
    fs.mkdirSync(path.dirname(dependency), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(config, "{}");
    fs.writeFileSync(dependency, "{}");

    // 1. A served dependency gives the next run a worker, which preloads a
    //    synchronous long-lived child in place of the compiler.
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
    const pidFile = path.join(root, "compiler.pid");
    const preload = path.join(root, "compiler.cjs");
    fs.writeFileSync(
      preload,
      [
        `const { spawnSync } = require("node:child_process");`,
        `spawnSync(process.execPath, ["-e", ${JSON.stringify(
          `require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000);`,
        )}, ${JSON.stringify(pidFile)}], {`,
        `  env: { ...process.env, NODE_OPTIONS: "" },`,
        `  stdio: "ignore",`,
        `  windowsHide: true,`,
        `});`,
      ].join("\n"),
    );
    const runDir = path.join(root, "run");
    fs.mkdirSync(runDir);
    const stop = RuntimeDependencyPrebuild.start({
      runDir,
      store,
      orphanCacheDir: path.join(
        cacheRoot,
        SourceBuildCacheLayout.ORPHAN_CACHE_DIRNAME,
      ),
      entry,
      tsconfig: config,
      projectRoot: project,
      plugins: undefined,
      environment: () => ({
        ...process.env,
        NODE_OPTIONS: `--require ${JSON.stringify(preload)}`,
      }),
    });
    try {
      const deadline = Date.now() + 30_000;
      while (
        !fs.existsSync(pidFile) ||
        fs.readFileSync(pidFile, "utf8") === ""
      ) {
        assert.ok(Date.now() < deadline, "the worker started its compiler");
        await wait(25);
      }
      compiler = Number(fs.readFileSync(pidFile, "utf8"));
    } finally {
      // 2. Stop the prebuild, as the launcher does before the run directory
      //    goes.
      await stop();
    }

    // 3. The compiler ended with its worker.
    const ended = Date.now() + 10_000;
    while (alive(compiler)) {
      assert.ok(Date.now() < ended, "the worker's compiler ended with it");
      await wait(50);
    }
    compiler = undefined;
  } finally {
    if (compiler !== undefined && alive(compiler))
      try {
        process.kill(compiler);
      } catch {
        // It ended meanwhile.
      }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
