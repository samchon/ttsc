import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";

/**
 * Verifies a completed run that served no dependency records an empty list, and
 * the next run starts no prebuild worker.
 *
 * A missing list and an empty list used to mean the same thing, so every run
 * seeded every project reference (samchon/ttsc#2158).
 *
 * 1. Start once with no record and count the seeded project.
 * 2. Remember an empty run for each way a signal ends one: the first-run state
 *    remains.
 * 3. Remember a completed empty run, then start again: no worker starts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production prebuild reads and writes its record and decides whether to spawn. Worker assignment is observed from the manifest the start writes only when it has projects.
 * @evidence contracts/testing.md#independent-expectations The fixture's reference and its TypeScript export are the reason a missing record seeds one project. An empty record is the reason it seeds none.
 * @evidence contracts/testing.md#distinguishing-cases A missing record, a completed empty record and an interrupted empty remember are separate. A run that served a project is a different test.
 * @evidence contracts/testing.md#execution-ownership The unit runner uses a temporary workspace and removes it. Spawned workers are stopped before the directory goes.
 */
export async function test_dependency_prebuild_treats_an_empty_list_as_an_answer(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-prebuild-empty-"));
  const stops: RuntimeDependencyPrebuild.StopHandle[] = [];
  try {
    const entry = path.join(root, "app", "tsconfig.json");
    const dependency = path.join(root, "lib", "tsconfig.json");
    fs.mkdirSync(path.join(root, "app"), { recursive: true });
    fs.mkdirSync(path.join(root, "lib", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "lib", "package.json"),
      JSON.stringify({ name: "lib", exports: { ".": "./src/index.ts" } }),
    );
    fs.writeFileSync(
      path.join(root, "lib", "src", "index.ts"),
      "export const value = 1;\n",
    );
    fs.writeFileSync(
      dependency,
      JSON.stringify({
        compilerOptions: { composite: true },
        include: ["src"],
      }),
    );
    fs.writeFileSync(
      entry,
      JSON.stringify({ references: [{ path: "../lib" }] }),
    );
    const store = path.join(root, "store");
    const runDir = path.join(root, "run");
    fs.mkdirSync(runDir, { recursive: true });
    const manifest = path.join(runDir, "prebuild-manifest.json");
    const start = () => {
      const stop = RuntimeDependencyPrebuild.start({
        runDir,
        store,
        orphanCacheDir: path.join(root, "orphans"),
        tsconfig: entry,
        projectRoot: path.join(root, "app"),
        plugins: undefined,
        execArgv: [],
        environment: () => ({ ...process.env }),
      });
      stops.push(stop);
      return fs.existsSync(manifest);
    };
    assert.equal(start(), true, "a missing list still seeds the reference");
    await Promise.all(stops.splice(0).map((stop) => stop()));
    fs.rmSync(manifest, { force: true });
    for (const [code, signal] of [
      [null, "SIGTERM"],
      [130, null],
      [143, null],
      [null, null],
    ] as const)
      RuntimeDependencyPrebuild.remember({
        runDirs: [runDir],
        completed: RuntimeDependencyPrebuild.completed(code, signal),
        store,
        tsconfig: entry,
        plugins: undefined,
      });
    assert.equal(
      start(),
      true,
      "an interrupted run that served nothing leaves the first-run state",
    );
    await Promise.all(stops.splice(0).map((stop) => stop()));
    fs.rmSync(manifest, { force: true });
    // A failure the program reports is an end by itself.
    assert.equal(RuntimeDependencyPrebuild.completed(1), true);
    RuntimeDependencyPrebuild.remember({
      runDirs: [runDir],
      completed: RuntimeDependencyPrebuild.completed(0),
      store,
      tsconfig: entry,
      plugins: undefined,
    });
    assert.equal(start(), false, "a completed empty list starts no worker");
  } finally {
    await Promise.all(stops.map((stop) => stop()));
    fs.rmSync(root, { force: true, recursive: true });
  }
}
