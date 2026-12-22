import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";

/**
 * Verifies which dependency projects the next run of an entry prebuilds: what
 * the last completed run of that same entry served, an empty list included.
 *
 * A missing list and an empty list used to mean the same thing, so every run
 * seeded every project reference (samchon/ttsc#2158). The list was also named
 * by the project alone, so two entries of one config replaced each other's
 * (samchon/ttsc#2204).
 *
 * 1. Start with no record: the reference is seeded only under the export condition
 *    that loads its TypeScript.
 * 2. Remember an empty run for each way a signal ends one: the first-run state
 *    remains.
 * 3. Remember a completed empty run, then start again: no worker starts.
 * 4. Remember a project for another entry of the config: each entry keeps its own
 *    answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The production prebuild reads and writes its records and selects the projects. The selection is observed from the manifest a start writes only when it has projects.
 * @evidence contracts/testing.md#independent-expectations The fixture's reference and its TypeScript export are the reason a missing record seeds one project. An empty record is the reason it seeds none.
 * @evidence contracts/testing.md#distinguishing-cases A run without the export condition, a missing record, a completed empty record, an interrupted empty remember and a second entry of the same config are separate.
 * @evidence contracts/testing.md#execution-ownership The unit runner uses a temporary workspace and removes it. An inspector option in the worker environment keeps every start from spawning a process.
 */
export async function test_dependency_prebuild_treats_an_empty_list_as_an_answer(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-prebuild-empty-"));
  try {
    const tsconfig = path.join(root, "app", "tsconfig.json");
    const server = path.join(root, "app", "server.ts");
    const runner = path.join(root, "app", "runner.ts");
    const dependency = path.join(root, "lib", "tsconfig.json");
    fs.mkdirSync(path.join(root, "app"), { recursive: true });
    fs.mkdirSync(path.join(root, "lib", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "lib", "package.json"),
      JSON.stringify({
        name: "lib",
        exports: {
          ".": { development: "./src/index.ts", default: "./dist/index.js" },
        },
      }),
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
      tsconfig,
      JSON.stringify({ references: [{ path: "../lib" }] }),
    );
    const store = path.join(root, "store");
    const runDir = path.join(root, "run");
    fs.mkdirSync(runDir, { recursive: true });
    const starts = async (
      entry: string,
      execArgv = ["--conditions=development"],
    ): Promise<boolean> => {
      const manifest = path.join(runDir, "prebuild-manifest.json");
      await RuntimeDependencyPrebuild.start({
        runDir,
        store,
        orphanCacheDir: path.join(root, "orphans"),
        entry,
        tsconfig,
        projectRoot: path.join(root, "app"),
        plugins: undefined,
        execArgv,
        environment: () => ({ NODE_OPTIONS: "--inspect" }),
      })();
      const started = fs.existsSync(manifest);
      fs.rmSync(manifest, { force: true });
      return started;
    };
    const remember = (entry: string, completed: boolean): void =>
      RuntimeDependencyPrebuild.remember({
        runDirs: [runDir],
        completed,
        store,
        entry,
        tsconfig,
        plugins: undefined,
      });
    assert.equal(
      await starts(server, []),
      false,
      "an export the run loads as JavaScript needs no build",
    );
    assert.equal(
      await starts(server),
      true,
      "a missing list still seeds the reference",
    );
    for (const [code, signal] of [
      [null, "SIGTERM"],
      [130, null],
      [143, null],
      [null, null],
    ] as const)
      remember(server, RuntimeDependencyPrebuild.completed(code, signal));
    assert.equal(
      await starts(server),
      true,
      "an interrupted run that served nothing leaves the first-run state",
    );
    // A failure the program reports is an end by itself.
    assert.equal(RuntimeDependencyPrebuild.completed(1), true);
    remember(server, RuntimeDependencyPrebuild.completed(0));
    assert.equal(
      await starts(server),
      false,
      "a completed empty list starts no worker",
    );
    assert.equal(
      await starts(runner),
      true,
      "another entry of the config has no list yet",
    );
    RuntimeDependencyPrebuild.note(runDir, dependency);
    remember(runner, true);
    assert.deepEqual(
      [await starts(server), await starts(runner)],
      [false, true],
      "each entry keeps the list of its own last run",
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true });
  }
}
