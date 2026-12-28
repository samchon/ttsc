import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerProjectSelection } from "../../../../../packages/ttsc/src/compiler/internal/project/CompilerProjectSelection";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { countCalls } from "../../internal/countCalls";

/**
 * Verifies that a project named by no response file is looked up once and its
 * arguments are read once, because every launch pays for both
 * (samchon/ttsc#3262).
 *
 * 1. Select the nearest config of a folder without one.
 * 2. Add a nearer config, and select it.
 * 3. Name another project.
 *
 * @evidence contracts/testing.md#behavioral-verification The production selection reads real config files, and the engine counts how often it enters the search and the reader of the arguments.
 * @evidence contracts/testing.md#independent-expectations A direct project has one locator and one list of arguments. The selected path of each row is written by hand.
 * @evidence contracts/testing.md#distinguishing-cases The same folder selects a farther and then a nearer config, and a named project passes over both. An operand that begins with `@` is no response file.
 * @evidence contracts/testing.md#execution-ownership A fresh worker counts over one temporary project; no process starts. Which project wins behind a response file belongs to test_compiler_project_selection_preserves_argument_order_and_cwd.
 */
export async function test_a_direct_project_is_looked_up_once(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const config = '{"files":[]}';
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "a/child/entry.ts": "",
      "a/tsconfig.json": config,
      "b/tsconfig.json": config,
    }),
  );
  const child = path.join(root, "a", "child");
  const farther = path.join(root, "a", "tsconfig.json");
  const nearer = path.join(child, "tsconfig.json");
  const named = path.join(root, "b");
  const passthrough = ["--outDir", "@scalar"];
  type Selection = ReturnType<typeof CompilerProjectSelection.read>;
  const select = async (
    tsconfig: string | undefined,
    expected: string,
  ): Promise<Selection> => {
    let selection: Selection | undefined;
    const read = (): void => {
      selection = CompilerProjectSelection.read({
        cwd: child,
        passthrough,
        tsconfig,
      });
    };
    for (const name of ["resolveProjectIdentity", "readCompilerOptionValues"])
      assert.equal(await countCalls(`/${name}.ts`, name, read), 1, name);
    assert.ok(selection !== undefined);
    assert.equal(selection.project.path, expected);
    assert.equal(selection.compilerArgsCwd, path.dirname(expected));
    assert.deepEqual(selection.args, passthrough);
    assert.deepEqual([...selection.assignments], [["outDir", "@scalar"]]);
    return selection;
  };

  // 1. The nearer place is an input, for a config there changes the answer.
  const first = await select(undefined, farther);
  assert.ok(first.project.configSelectionInputs?.has(nearer));

  // 2.
  fs.writeFileSync(nearer, "{}");
  await select(undefined, nearer);

  // 3.
  await select(named, path.join(named, "tsconfig.json"));
}
