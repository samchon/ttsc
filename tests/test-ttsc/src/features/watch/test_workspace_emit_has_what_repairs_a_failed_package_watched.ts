import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import { workspaceInputsChanged } from "../../../../../packages/ttsc/src/compiler/internal/build/workspaceInputsChanged";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an emit whose package cannot load its plugins has the files watched
 * that repair the package (samchon/ttsc#3903).
 *
 * The package is not the project of the watch, so the emit alone knows what its
 * plugins read. A file it leaves out can be repaired without a new emit.
 *
 * 1. Let the load of one package name a present and a missing file and fail: the
 *    emit fails with the same error, and the watch holds both files beside the
 *    config of the package.
 * 2. Change each of them: the held state differs from the disk.
 * 3. Let the load fail without a file: only the config is held.
 *
 * @evidence contracts/testing.md#behavioral-verification The production planner runs over a real workspace; the case reads the inputs it hands to the watch and asks the production comparison whether they moved.
 * @evidence contracts/testing.md#independent-expectations The authored load names both files, and the case itself edits and restores them.
 * @evidence contracts/testing.md#distinguishing-cases A present file that is edited, a missing one that appears, a config that is edited and a failure that names nothing.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the load, the listing and the emit, so it starts no process.
 */
export async function test_workspace_emit_has_what_repairs_a_failed_package_watched(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.json": "{}",
      "src/index.ts": "export {};",
      "packages/engine/package.json": "{}",
      "packages/engine/rules.cjs": "broken",
      "packages/engine/tsconfig.json": "{}",
      "packages/engine/src/index.ts": "export {};",
    }),
  );
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const engine = at("packages", "engine", "src", "index.ts");
  const config = at("packages", "engine", "tsconfig.json");
  const present = at("packages", "engine", "rules.cjs");
  const missing = at("packages", "engine", "rules.json");
  const execution = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  const failure = new Error("the rules do not load");

  /** Emit once over a failing load. Returns what the watch then holds. */
  const emit = async (
    repairs: readonly string[],
  ): Promise<Readonly<Record<string, string>>> => {
    let held: Readonly<Record<string, string>> = {};
    await assert.rejects(
      WatchInputPublication.runAsync(
        WorkspaceTransformPlan.emit(
          { onWorkspaceInputs: (inputs) => void (held = inputs) },
          execution,
          [],
          {
            build: () => assert.fail("a failed package emits nothing"),
            *load(tsconfig, _publish, repair) {
              assert.equal(tsconfig, config);
              if (repairs.length !== 0)
                yield repair?.({
                  files: repairs,
                  globs: [],
                  reloadFiles: repairs,
                  root: path.dirname(config),
                });
              throw failure;
            },
            sources: () => [at("src", "index.ts"), engine],
          },
        ),
      ),
      (error) => error === failure,
    );
    return held;
  };
  const ledger = new TestFailureLedger();

  // 1.
  const held = await emit([present, missing]);
  for (const file of [config, present, missing])
    ledger.row(`${path.basename(file)} is held`, () =>
      assert.notEqual(held[file], undefined),
    );
  ledger.row("nothing moved yet", () =>
    assert.equal(workspaceInputsChanged(held), false),
  );

  // 2.
  for (const file of [config, present, missing])
    ledger.row(`${path.basename(file)} is repaired`, () => {
      const before = fs.existsSync(file)
        ? fs.readFileSync(file, "utf8")
        : undefined;
      fs.writeFileSync(file, '{ "repaired": true }');
      try {
        assert.equal(workspaceInputsChanged(held), true);
      } finally {
        if (before === undefined) fs.rmSync(file);
        else fs.writeFileSync(file, before);
      }
    });

  // 3.
  await ledger.rowAsync("a failure without a file", async () => {
    const alone = await emit([]);
    assert.notEqual(alone[config], undefined);
    assert.equal(alone[present], undefined);
    assert.equal(alone[missing], undefined);
  });
  ledger.throwIfFailed("A failed package left its repair unwatched");
}
