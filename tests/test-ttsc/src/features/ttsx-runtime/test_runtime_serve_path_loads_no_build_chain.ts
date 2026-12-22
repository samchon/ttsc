import fs from "node:fs";

import { assert, path, workspaceRoot } from "../../internal/script-unit";

/**
 * Verifies that neither the runtime hooks nor the modules serving a checked
 * entry build load the runtime build chain.
 *
 * Every TypeScript module a warm run loads is served from its entry build, yet
 * the serving lane reached its modules through the build barrel, so each warm
 * run's process loaded `runBuild`, the plugin loader and the compiler spawn
 * (about 250 modules, 0.3 s on a 6000-module project) before its first module
 * ran. A process that loads no TypeScript, such as the evaluator of a CommonJS
 * plugin descriptor, needs only the hooks.
 *
 * 1. Follow every import that remains at run time from the serving barrel.
 * 2. Require the barrel's own serving modules among them, and none of the build
 *    chain's modules.
 * 3. Follow the preload of every process: it also reaches no serving module.
 * 4. Follow the build barrel the same way and find the same build modules there,
 *    so the walk can see them.
 *
 * @evidence contracts/testing.md#behavioral-verification The walk reads the maintained sources, whose static imports are what Node loads first.
 * @evidence contracts/testing.md#independent-expectations The expected and forbidden module files are named literally from the source tree, independent of the barrel's export list.
 * @evidence contracts/testing.md#distinguishing-cases The serving barrel must exclude exactly the build modules the build barrel is seen to reach, so a walk that never sees them cannot pass.
 * @evidence contracts/testing.md#execution-ownership The case only reads repository sources.
 */
export function test_runtime_serve_path_loads_no_build_chain(): void {
  const source = path.join(workspaceRoot, "packages/ttsc/src");
  const loaded = (barrel: string): Set<string> => {
    const found = new Set<string>();
    const pending = [path.join(source, "launcher/internal/runtime", barrel)];
    for (let file = pending.pop(); file; file = pending.pop()) {
      const name = path.relative(source, file).split(path.sep).join("/");
      if (found.has(name)) continue;
      found.add(name);
      // Statements start a line; a type-only one leaves no import behind.
      for (const [, clause, specifier] of fs
        .readFileSync(file, "utf8")
        .matchAll(
          /^(?:import|export)\s+(?!type\b)(?:([\w*{},\s]*?)\sfrom\s+)?"(\.[^"]+)";/gm,
        )) {
        const names = /^\{([^}]*)\}\s*$/.exec(clause ?? "")?.[1];
        if (
          names !== undefined &&
          names
            .split(",")
            .filter((entry) => entry.trim() !== "")
            .every((entry) => /^\s*type\s/.test(entry))
        )
          continue;
        const target = path.resolve(path.dirname(file), specifier!);
        const module = [`${target}.ts`, path.join(target, "index.ts")].find(
          (candidate) => fs.existsSync(candidate),
        );
        assert.ok(module, `${name} imports ${specifier}`);
        pending.push(module);
      }
    }
    return found;
  };
  const buildChain = [
    "compiler/internal/build/RuntimeBuildCache.ts",
    "compiler/internal/build/runBuild.ts",
    "compiler/internal/spawnNative.ts",
    "launcher/internal/buildSingleRootProject.ts",
    "plugin/internal/load/loadProjectPlugins.ts",
  ];

  const serve = loaded("RuntimeServePath.ts");
  for (const module of [
    "launcher/internal/runtime/RuntimeEntrySources.ts",
    "launcher/internal/runtime/RuntimeManifestRegistry.ts",
    "launcher/internal/runtime/RuntimeModuleFormat.ts",
  ])
    assert.ok(serve.has(module), module);
  for (const module of buildChain)
    assert.equal(serve.has(module), false, module);

  const preload = loaded("../runtimeHookPreload.ts");
  assert.ok(preload.has("launcher/internal/runtime/installRuntimeHooks.ts"));
  for (const module of [
    ...buildChain,
    "launcher/internal/runtime/RuntimeManifestRegistry.ts",
  ])
    assert.equal(preload.has(module), false, module);

  const build = loaded("RuntimeBuildPath.ts");
  for (const module of buildChain) assert.ok(build.has(module), module);
}
