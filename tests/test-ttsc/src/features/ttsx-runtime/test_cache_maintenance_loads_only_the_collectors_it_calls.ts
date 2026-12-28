import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import ts from "ts-legacy";

import type { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the maintenance of the plugin caches loads a collector only to call
 * it, and calls none for a cache that the caller owns.
 *
 * Every start asks for this maintenance, and hardly any has something to
 * collect. Loading all collectors first made each start pay for them
 * (samchon/ttsc#3374).
 *
 * 1. Start a layout, and require no collector loaded.
 * 2. Ask for maintenance with a cache directory of the caller, by argument and by
 *    `TTSC_CACHE_DIR`: nothing is loaded.
 * 3. Give only the Go objects a place of the caller: they stay untouched.
 * 4. Ask with the default places, and for the answers alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The production module is compiled as shipped and runs with a loader of its own, which records the requested modules and the directories that their collectors get.
 * @evidence contracts/testing.md#independent-expectations Only default roots permit automatic maintenance. Each expected list names the collectors by hand, and their directories are the ones this case passed.
 * @evidence contracts/testing.md#distinguishing-cases The caller owns the whole cache, just the Go objects by either variable, or nothing. The separate request for answers needs only its own collector.
 * @evidence contracts/testing.md#execution-ownership The case owns its module instance and the answers of its collectors. It starts no process and leaves the shared module cache intact.
 */
export function test_cache_maintenance_loads_only_the_collectors_it_calls(): void {
  const file = path.join(
    TestProject.WORKSPACE_ROOT,
    "packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout.ts",
  );
  const javascript = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const start = compileFunction(javascript, ["exports", "require"]);
  const require = createRequire(file);
  const root = TestProject.tmpdir("ttsc-collectors-");
  const pluginRoot = path.join(root, "plugins");
  const goBuildRoot = path.join(root, "go-build");
  const files = "pruneCacheFileRoot";
  const plugins = "prunePluginCacheRoot";
  const objects = "pruneGoBuildCacheRoot";
  const paths = { root, pluginRoot, goBuildRoot };
  const owned = { ...paths, goBuildRootSource: "ttsc-cache" as const };
  type Layout = typeof SourceBuildCacheLayout;
  const ledger = new TestFailureLedger();
  const check = (
    name: string,
    run: (layout: Layout) => void,
    expected: string[],
  ): void =>
    ledger.row(name, () => {
      const requested: string[] = [];
      const collected: string[] = [];
      const entry = {} as { SourceBuildCacheLayout: Layout };
      start(entry, (id: string) => {
        if (!id.startsWith("./prune")) return require(id);
        const module = id.slice(2);
        requested.push(module);
        return { [module]: (directory: string) => collected.push(directory) };
      });
      const layout = entry.SourceBuildCacheLayout;
      assert.deepEqual(requested, []);
      run(layout);
      assert.deepEqual(requested, expected);
      assert.deepEqual(
        collected,
        expected.flatMap((module) =>
          module === files
            ? layout.CACHE_FILE_DIRNAMES.map((part) => path.join(root, part))
            : [module === plugins ? pluginRoot : goBuildRoot],
        ),
      );
    });
  check(
    "a cache directory by argument",
    (layout) => layout.maybePruneSourceBuildCaches(owned, root, {}),
    [],
  );
  check(
    "a cache directory by variable",
    (layout) =>
      layout.maybePruneSourceBuildCaches(owned, undefined, {
        TTSC_CACHE_DIR: root,
      }),
    [],
  );
  for (const goBuildRootSource of ["GOCACHE", "TTSC_GO_CACHE_DIR"] as const)
    check(
      `Go objects by ${goBuildRootSource}`,
      (layout) =>
        layout.maybePruneSourceBuildCaches(
          { ...paths, goBuildRootSource },
          undefined,
          {},
        ),
      [plugins, files],
    );
  check(
    "default places",
    (layout) => layout.maybePruneSourceBuildCaches(owned, undefined, {}),
    [plugins, objects, files],
  );
  check("answers alone", (layout) => layout.pruneCacheFiles(root), [files]);
  ledger.throwIfFailed("collectors of cache maintenance");
}
