import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import { workspaceInputsChanged } from "../../../../../packages/ttsc/src/compiler/internal/build/workspaceInputsChanged";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { passClock } from "../../../../utils/src/internal/passClock";

/**
 * Verifies an emit whose package cannot load its plugins has the files watched
 * that repair the package (samchon/ttsc#3903).
 *
 * The package is not the project of the watch, so the emit alone knows what its
 * plugins read. A file it leaves out can be repaired without a new emit.
 *
 * 1. Let the load of one package name a present and a missing file and a folder,
 *    and fail: the emit fails with the same error, and the watch holds them
 *    beside the config of the package. None of them counts as moved.
 * 2. Change each file: the held state differs from the disk.
 * 3. Let the load fail without a file: only the config is held.
 * 4. Save one of the files after the load read it and before it fails. The state
 *    held for it already counts as moved, or that save would start no build.
 *    Other entries of the folder do not move it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production planner runs over a real workspace; the case reads the inputs it hands to the watch and asks the production comparison whether they moved.
 * @evidence contracts/testing.md#independent-expectations The authored load names the files, and the case itself edits and restores them.
 * @evidence contracts/testing.md#distinguishing-cases A present file that is edited, a missing one that appears, a config that is edited and a failure that names nothing. The same three are saved during the load and after it, beside a folder that stands.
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
  const folder = at("packages", "engine");
  const execution = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  const failure = new Error("the rules do not load");

  /**
   * Emit once over a failing load. Returns what the watch then holds.
   *
   * @param save Runs once the load has read its files.
   */
  const emit = async (
    repairs: readonly string[],
    save: () => void = () => undefined,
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
            *load(tsconfig, _publish, describe) {
              assert.equal(tsconfig, config);
              save();
              if (repairs.length !== 0) yield describe?.(repairs, 0);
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
  const named = [present, missing, folder];
  /** Save a file, do something, and put back what it held. */
  const saved = async (
    file: string,
    body: (save: () => void) => void | Promise<void>,
  ): Promise<void> => {
    const before = fs.existsSync(file)
      ? fs.readFileSync(file, "utf8")
      : undefined;
    try {
      await body(() => fs.writeFileSync(file, '{ "repaired": true }'));
    } finally {
      if (before === undefined) fs.rmSync(file);
      else fs.writeFileSync(file, before);
    }
  };
  /** Let the last write grow older than a load doubts. */
  const age = (): void => passClock(Date.now() + 100);

  // 1.
  age();
  const held = await emit(named);
  for (const file of [config, ...named])
    ledger.row(`${path.basename(file)} is held`, () =>
      assert.notEqual(held[file], undefined),
    );
  ledger.row("nothing moved yet", () =>
    assert.equal(workspaceInputsChanged(held), false, JSON.stringify(held)),
  );

  // 2.
  for (const file of [config, present, missing])
    await ledger.rowAsync(`${path.basename(file)} is repaired`, () =>
      saved(file, (save) => {
        save();
        assert.equal(workspaceInputsChanged(held), true);
      }),
    );

  // 3.
  await ledger.rowAsync("a failure without a file", async () => {
    const alone = await emit([]);
    assert.notEqual(alone[config], undefined);
    assert.equal(alone[present], undefined);
    assert.equal(alone[missing], undefined);
  });

  // 4.
  for (const file of [config, present, missing])
    await ledger.rowAsync(`${path.basename(file)} is saved meanwhile`, () =>
      saved(file, async (save) => {
        age();
        const late = await emit(named, save);
        assert.deepEqual(
          [config, ...named].filter((one) =>
            workspaceInputsChanged({ [one]: late[one]! }),
          ),
          [file],
          "what counts as moved",
        );
      }),
    );
  ledger.throwIfFailed("A failed package left its repair unwatched");
}
