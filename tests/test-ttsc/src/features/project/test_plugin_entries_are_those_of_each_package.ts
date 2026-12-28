import assert from "node:assert/strict";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { ProjectPluginEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/ProjectPluginEntries";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the plugins of a workspace package are those its own config names,
 * resolved from its own directory.
 *
 * Packages of one monorepo are checked side by side. An entry that leaked from a
 * neighbour would run its rules over sources that never asked for them.
 *
 * 1. Lay out three packages of one workspace: two name a different local plugin
 *    each, and one names none.
 * 2. Read the entries of each: its own plugin with its own directory, and nothing
 *    for the last.
 *
 * @evidence contracts/testing.md#behavioral-verification The production config reader and entry resolution run over real package files.
 * @evidence contracts/testing.md#independent-expectations Each entry is what the unit wrote into that package's config, beside that package's directory.
 * @evidence contracts/testing.md#distinguishing-cases Two packages with different plugins and one without any, in one workspace.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned workspace; no plugin is loaded and no process starts.
 */
export function test_plugin_entries_are_those_of_each_package(): void {
  const own = (transform?: string): string =>
    JSON.stringify({
      compilerOptions: {
        strict: true,
        ...(transform === undefined ? {} : { plugins: [{ transform }] }),
      },
      include: ["src/**/*.ts"],
    });
  const packages = [
    ["pkg-a", "./plugin-a.cjs"],
    ["pkg-b", "./plugin-b.cjs"],
    ["pkg-c", undefined],
  ] as const;
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
      ...Object.fromEntries(
        packages.flatMap(([name, transform]) => [
          [`packages/${name}/package.json`, `{"name":"@mono/${name}"}`],
          [`packages/${name}/tsconfig.json`, own(transform)],
          [`packages/${name}/src/index.ts`, "export {};\n"],
        ]),
      ),
    }),
  );
  const ledger = new TestFailureLedger();
  for (const [name, transform] of packages)
    ledger.row(name, () => {
      const directory = path.join(root, "packages", name);
      assert.deepEqual(
        ProjectPluginEntries.resolvePluginEntries(
          readProjectConfig({
            cwd: directory,
            tsconfig: path.join(directory, "tsconfig.json"),
          }),
        ),
        transform === undefined
          ? []
          : [{ baseDir: directory, config: { transform } }],
      );
    });
  ledger.throwIfFailed("a package has the plugins of another");
}
