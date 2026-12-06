import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { ProjectPluginEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/ProjectPluginEntries";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies automatic plugin discovery identifies a transform by the file it
 * resolves to, not by its spelling.
 *
 * Packages commonly publish their descriptor as `./plugin.cjs`. Two such
 * packages are distinct plugins and must both contribute their own options. A
 * tsconfig entry that names one of those files by a package path is the same
 * plugin, so discovery must not add it a second time.
 *
 * 1. Discover two dependencies whose markers both spell `./plugin.cjs`.
 * 2. Configure one of the files through its package path and discover again.
 *
 * @evidence contracts/testing.md#behavioral-verification The real config reader feeds ProjectPluginEntries.resolvePluginEntries over authored manifests, and the returned entries are compared whole.
 * @evidence contracts/testing.md#independent-expectations Each authored marker declares its own option, and Node resolution places each `./plugin.cjs` under its own package; a configured package path to `plugin-b/plugin.cjs` names that same file.
 * @evidence contracts/testing.md#distinguishing-cases Identical relative spellings with distinct files are both kept, while different spellings of one file collapse to the configured entry. Deduplication by raw spelling fails the first case, and no deduplication fails the second.
 * @evidence contracts/testing.md#execution-ownership Unit test: discovery reads temporary manifests in this process and evaluates no descriptor; each descriptor throws if loaded. Descriptor loading and native emit belong to the plugin loader units and the installed build boundaries.
 */
export function test_plugin_discovery_identifies_transforms_by_resolved_path(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-plugin-identity-"),
  );
  try {
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "consumer",
        dependencies: { "plugin-a": "1.0.0", "plugin-b": "1.0.0" },
      }),
    );
    const packages = ["a", "b"].map((name) => {
      const directory = path.join(root, "node_modules", `plugin-${name}`);
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(
        path.join(directory, "package.json"),
        JSON.stringify({
          name: `plugin-${name}`,
          ttsc: { plugin: { transform: "./plugin.cjs", mark: name } },
        }),
      );
      fs.writeFileSync(
        path.join(directory, "plugin.cjs"),
        'throw new Error("discovery must not load a descriptor");\n',
      );
      return directory;
    });
    const tsconfig = path.join(root, "tsconfig.json");
    const discover = (plugins: unknown[]) => {
      fs.writeFileSync(
        tsconfig,
        JSON.stringify({ compilerOptions: { plugins } }),
      );
      return ProjectPluginEntries.resolvePluginEntries(
        readProjectConfig({ tsconfig }),
      );
    };

    assert.deepEqual(discover([]), [
      {
        baseDir: packages[0],
        config: { transform: "./plugin.cjs", mark: "a" },
      },
      {
        baseDir: packages[1],
        config: { transform: "./plugin.cjs", mark: "b" },
      },
    ]);
    assert.deepEqual(discover([{ transform: "plugin-b/plugin.cjs" }]), [
      { baseDir: root, config: { transform: "plugin-b/plugin.cjs" } },
      {
        baseDir: packages[0],
        config: { transform: "./plugin.cjs", mark: "a" },
      },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
