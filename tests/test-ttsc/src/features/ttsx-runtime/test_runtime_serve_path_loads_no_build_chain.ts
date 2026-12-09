import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { assert, path, workspaceRoot } from "../../internal/script-unit";

/**
 * Verifies that the modules serving a checked entry build load without the
 * runtime build chain.
 *
 * Every TypeScript module a warm run loads is served from its entry build, yet
 * the serving lane reached its modules through the build barrel, so each warm
 * run's process loaded `runBuild`, the plugin loader and the compiler spawn
 * (about 250 modules, 0.3 s on a 6000-module project) before its first module
 * ran.
 *
 * 1. In a fresh Node child, load the serving barrel and list the repository
 *    modules it loaded.
 * 2. Require the barrel's own serving modules among them, and none of the build
 *    chain's modules.
 * 3. Load the build barrel in another child and observe the same build modules
 *    there, so the probe can see them.
 *
 * @evidence contracts/testing.md#behavioral-verification A Node child loads the maintained barrels through the unit loader and reports the module cache Node itself populated.
 * @evidence contracts/testing.md#independent-expectations The expected and forbidden module files are named literally from the source tree, independent of the barrel's export list.
 * @evidence contracts/testing.md#distinguishing-cases The serving barrel must exclude exactly the build modules the build barrel is observed to load, so a probe that never sees them cannot pass.
 * @evidence contracts/testing.md#execution-ownership A unit test that spawns two bounded Node children running repository source through the unit loader, with no fixture and no environment change.
 */
export function test_runtime_serve_path_loads_no_build_chain(): void {
  const runtime = path.join(
    workspaceRoot,
    "packages/ttsc/src/launcher/internal/runtime",
  );
  const loaded = (barrel: string): string[] => {
    const script = `
      require(${JSON.stringify(path.join(runtime, barrel))});
      process.stdout.write(JSON.stringify(Object.keys(require.cache)));
    `;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        pathToFileURL(
          path.join(workspaceRoot, "config/register-unit-loader.mjs"),
        ).href,
        "-e",
        script,
      ],
      { cwd: workspaceRoot, encoding: "utf8", timeout: 60_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    return (JSON.parse(result.stdout) as string[]).map((file) =>
      path.relative(workspaceRoot, file).split(path.sep).join("/"),
    );
  };
  const buildChain = [
    "packages/ttsc/src/compiler/internal/build/runBuild.ts",
    "packages/ttsc/src/compiler/internal/spawnNative.ts",
    "packages/ttsc/src/launcher/internal/buildSingleRootProject.ts",
    "packages/ttsc/src/plugin/internal/load/loadProjectPlugins.ts",
  ];

  const serve = loaded("RuntimeServePath.ts");
  for (const module of [
    "packages/ttsc/src/launcher/internal/runtime/RuntimeEntrySources.ts",
    "packages/ttsc/src/launcher/internal/runtime/RuntimeManifestRegistry.ts",
    "packages/ttsc/src/launcher/internal/runtime/RuntimeModuleFormat.ts",
  ])
    assert.ok(serve.includes(module), module);
  for (const module of buildChain)
    assert.equal(serve.includes(module), false, module);

  const build = loaded("RuntimeBuildPath.ts");
  for (const module of buildChain) assert.ok(build.includes(module), module);
}
