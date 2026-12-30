import assert from "node:assert/strict";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";

/**
 * Verifies a tsconfig plugin entry without a transform ends the load.
 *
 * TypeScript's language service selects its own plugins by `name` from the same
 * list, so an entry with a name alone is not ttsc's. Any other entry without a
 * transform is a mistake, and a load that passed over it would compile without
 * the plugin that the user asked for (samchon/ttsc#2871).
 *
 * 1. Load a project whose list holds an entry of the language service alone. It
 *    has no plugin, and that is no error.
 * 2. Put an empty entry, and one with an empty transform, beside it. Each ends the
 *    load with an error that names the missing field.
 *
 * @evidence contracts/testing.md#behavioral-verification The production loader reads a real tsconfig and returns its plugins or throws.
 * @evidence contracts/testing.md#independent-expectations The entries are authored here, and the name of the field that each of them lacks is the text the user has to read.
 * @evidence contracts/testing.md#distinguishing-cases The language service's entry stands in every list, alone and beside a malformed one, so it is the second entry that ends the load. One malformed entry has no field at all and one states an empty transform.
 * @evidence contracts/testing.md#execution-ownership A unit over private projects. The launch owner of the task answers each command, and no descriptor is evaluated.
 */
export function test_a_plugin_entry_without_a_transform_ends_the_load(): void {
  const evaluator = new AuthoredDescriptorEvaluator(
    () => ({}),
    () => [],
  );
  const load = (plugins: readonly object[]) => {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-plugin-entry-"),
    );
    TestProject.writeFiles(root, {
      "package.json": '{"private":true}',
      "tools/node": "authored node",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { plugins },
        files: [],
      }),
    });
    return evaluator.run(() =>
      loadProjectPlugins({
        binary: "",
        cacheDir: path.join(root, "cache"),
        cwd: root,
        env: SidecarEnvironment.merge(process.env, {
          TTSC_CACHE_DIR: undefined,
          TTSC_NODE_BINARY: path.join(root, "tools", "node"),
        }),
        tsconfig: path.join(root, "tsconfig.json"),
      }),
    );
  };
  const service = { name: "next" };
  const ledger = new TestFailureLedger();
  ledger.row("an entry of the language service", () =>
    assert.deepEqual(load([service]).nativePlugins, []),
  );
  for (const [name, entry] of [
    ["an empty entry", {}],
    ["an empty transform", { name: "empty", transform: "" }],
  ] as const)
    ledger.row(name, () =>
      assert.throws(
        () => load([service, entry]),
        /plugin entry is missing a string "transform" field/,
      ),
    );
  ledger.row("no descriptor", () =>
    assert.deepEqual(evaluator.evaluations, []),
  );
  ledger.throwIfFailed("a malformed plugin entry was passed over");
}
