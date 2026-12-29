import assert from "node:assert/strict";
import path from "node:path";

import { resolveProjectSelection } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveProjectSelection";
import { findDeclaredCompilerOption } from "../../../../../packages/unplugin/src/core/tsconfig/findDeclaredCompilerOption";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a module is compiled by its nearest config, and by the one that the
 * `project` option names when there is one.
 *
 * The config decides which plugins run. A folder that is named like a config is
 * none, and an option that is searched for near the module instead of read as a
 * path compiles with the plugins of another project.
 *
 * 1. Put a folder named `tsconfig.json` beside the module, and assert the config
 *    above it is selected and the folder is consulted.
 * 2. Name another config by its absolute path and by one relative to the working
 *    directory, and assert nothing else is consulted.
 * 3. Assert the plugins that each selected config declares.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveProjectSelection chooses among real files, and findDeclaredCompilerOption reads the chosen one.
 * @evidence contracts/testing.md#independent-expectations The configs, their plugin lists and the consulted paths are literals. The nearest config declares other plugins than the named one, so a wrong choice shows in them.
 * @evidence contracts/testing.md#distinguishing-cases A folder against a file of one name, a default against a named config, and an absolute against a relative name.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary folder. The working directory is an argument, and no declared plugin is loaded.
 */
export function test_a_module_compiles_by_its_nearest_or_its_named_config(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-project-selection-"),
  );
  const module = path.join(root, "src", "main.ts");
  const folder = path.join(root, "src", "tsconfig.json");
  const nearest = path.join(root, "tsconfig.json");
  const named = path.join(root, "tsconfig.unplugin.json");
  const nearestPlugins = [{ transform: "./plugin.cjs", prefix: "NEAREST:" }];
  const namedPlugins = [{ transform: "./plugin.cjs", prefix: "NAMED:" }];
  TestProject.writeFiles(root, {
    "src/main.ts": "export {};\n",
    "src/tsconfig.json/kept": "",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { plugins: nearestPlugins },
      include: ["src"],
    }),
    "tsconfig.unplugin.json": JSON.stringify({
      compilerOptions: { plugins: namedPlugins },
      extends: "./tsconfig.json",
    }),
    "tsconfig.silent.json": JSON.stringify({
      compilerOptions: { plugins: [] },
      extends: "./tsconfig.json",
    }),
  });
  const ledger = new TestFailureLedger();
  for (const [name, option, consulted, tsconfig, plugins] of [
    ["no option", undefined, [folder], nearest, nearestPlugins],
    ["an absolute option", named, [], named, namedPlugins],
    ["a relative option", "tsconfig.unplugin.json", [], named, namedPlugins],
    [
      "a config that clears the plugins",
      "tsconfig.silent.json",
      [],
      path.join(root, "tsconfig.silent.json"),
      [],
    ],
  ] as const)
    ledger.row(name, () => {
      const selection = resolveProjectSelection(
        module,
        option,
        undefined,
        undefined,
        () => root,
      );
      assert.deepEqual(selection, { consulted, tsconfig });
      assert.deepEqual(
        findDeclaredCompilerOption(selection.tsconfig, "plugins"),
        { baseDir: root, value: plugins },
      );
    });
  ledger.throwIfFailed("the config of a module");
}
