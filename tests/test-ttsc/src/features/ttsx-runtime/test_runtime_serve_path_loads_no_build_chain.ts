import fs from "node:fs";

import { assert, path, workspaceRoot } from "../../internal/script-unit";

/**
 * Verifies that neither the runtime hooks nor the modules serving a checked
 * entry build load the runtime build chain, and that no start loads the modules
 * of a native host.
 *
 * Every TypeScript module a warm run loads is served from its entry build, yet
 * the serving lane reached its modules through the build barrel, so each warm
 * run's process loaded `runBuild`, the plugin loader and the compiler spawn
 * (about 250 modules, 0.3 s on a 6000-module project) before its first module
 * ran. A process that loads no TypeScript, such as the evaluator of a CommonJS
 * plugin descriptor, needs only the hooks. One import of a compiler module in
 * the hooks makes every such process load it (samchon/ttsc#2350).
 *
 * A project without plugins starts no native host, yet every `ttsx` and
 * `ttsc/register` start loaded the plugin loader with the Go build chain behind
 * it, which was the longest part of a start that had nothing to compile.
 *
 * 1. Follow every import that remains at run time from the serving barrel. Require
 *    the barrel's own serving modules among them, and none of the build chain's
 *    modules.
 * 2. Follow the build barrel the same way and find the same build modules there,
 *    so the walk can see them.
 * 3. Follow each compiler entry to the build without loading a native host. Check
 *    that the ttsc launcher defers watch, prepare, cleanup and private emits.
 * 4. Follow the preload of every process: it reaches the hooks, but no compiler
 *    module, neither barrel and nothing a barrel hands out.
 *
 * @evidence contracts/testing.md#behavioral-verification The walk follows the static imports of the shipped sources, which decide what a process loads at its start.
 * @evidence contracts/testing.md#independent-expectations Command roles determine the required and excluded modules.
 * @evidence contracts/testing.md#distinguishing-cases The positional and runtime entries require the bundle reader. Plain dispatch avoids it.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this export. It reads source files only and starts no process.
 */
export function test_runtime_serve_path_loads_no_build_chain(): void {
  const source = path.join(workspaceRoot, "packages/ttsc/src");
  const imported = (name: string): string[] => {
    const file = path.join(source, name);
    const modules: string[] = [];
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
      modules.push(path.relative(source, module).split(path.sep).join("/"));
    }
    return modules;
  };
  const loaded = (entry: string): Set<string> => {
    const found = new Set([entry]);
    // A set iterates the members added meanwhile.
    for (const name of found)
      for (const module of imported(name)) found.add(module);
    return found;
  };
  const buildChain = [
    "compiler/internal/build/RuntimeBuildCache.ts",
    "compiler/internal/build/runBuild.ts",
    "compiler/internal/spawnNative.ts",
    "launcher/internal/buildSingleRootProject.ts",
  ];
  const nativeHost = [
    "compiler/internal/compileProjectInMemory.ts",
    "plugin/internal/load/loadProjectPlugins.ts",
    "plugin/internal/source/CompilerTarget.ts",
    "plugin/internal/source/GoEnvironmentReading.ts",
    "plugin/internal/source/SourcePluginWorkspace.ts",
    "plugin/internal/source/buildSourcePlugin.ts",
    "plugin/internal/source/pluginSourceStateHolds.ts",
  ];
  const environment = "compiler/internal/sharedHost/SidecarEnvironment.ts";
  const servePath = "launcher/internal/runtime/RuntimeServePath.ts";
  const buildPath = "launcher/internal/runtime/RuntimeBuildPath.ts";

  const serve = loaded(servePath);
  for (const module of [
    environment,
    "launcher/internal/runtime/RuntimeEntrySources.ts",
    "launcher/internal/runtime/RuntimeManifestRegistry.ts",
    "launcher/internal/runtime/RuntimeModuleFormat.ts",
  ])
    assert.ok(serve.has(module), module);
  for (const module of buildChain)
    assert.equal(serve.has(module), false, module);

  const build = loaded(buildPath);
  for (const module of [environment, ...buildChain])
    assert.ok(build.has(module), module);

  const host = loaded("compiler/internal/build/NativeHostPath.ts");
  for (const module of nativeHost) assert.ok(host.has(module), module);
  const prepare = "TtscCompiler.ts";
  const clean = "internal/cleanCompilerCaches.ts";
  const watch = "launcher/internal/watch/runWatch.ts";
  const topology = "launcher/internal/watch/AsyncWatchTopology.ts";
  const compiler = loaded(prepare);
  assert.ok(compiler.has("plugin/internal/load/loadProjectPlugins.ts"));
  assert.ok(compiler.has(clean));
  assert.ok(loaded(watch).has(topology));
  const positional = "compiler/internal/runSingleFileEmit.ts";
  const bundle = "compiler/internal/build/RuntimeEmitBundle.ts";
  assert.ok(loaded(positional).has(bundle));
  assert.ok(build.has(bundle));
  const plain = loaded("launcher/ttsc.ts");
  assert.ok(plain.has("compiler/internal/build/runBuild.ts"));
  const layout = "plugin/internal/source/SourceBuildCacheLayout.ts";
  assert.ok(plain.has(layout));
  assert.deepEqual(
    [
      prepare,
      clean,
      watch,
      topology,
      positional,
      bundle,
      "compiler/internal/build/RuntimeOutputDelivery.ts",
      "compiler/internal/build/RuntimeIncrementalState.ts",
      "compiler/internal/build/runExternalEmitProvenance.ts",
      "compiler/internal/EmitOwnershipIndex.ts",
      "launcher/internal/resolveSingleFileOutput.ts",
      "plugin/internal/source/legacyGlobalCacheTargets.ts",
      "internal/unpluginState.ts",
      "plugin/internal/source/pruneCacheFileRoot.ts",
      "plugin/internal/source/prunePluginCacheRoot.ts",
      "plugin/internal/source/pruneGoBuildCacheRoot.ts",
      ...nativeHost,
    ].filter((module) => plain.has(module)),
    [],
    "plain compiler loaded optional command modules",
  );

  for (const entry of ["launcher/ttsx.ts", "register.ts", buildPath]) {
    const started = loaded(entry);
    assert.ok(started.has("compiler/internal/build/runBuild.ts"), entry);
    assert.deepEqual(
      nativeHost.filter((module) => started.has(module)),
      [],
      entry,
    );
  }

  const deferred = new Set([
    servePath,
    buildPath,
    ...imported(servePath),
    ...imported(buildPath),
  ]);
  const preload = loaded("launcher/internal/runtimeHookPreload.ts");
  assert.ok(preload.has("launcher/internal/runtime/installRuntimeHooks.ts"));
  assert.deepEqual(
    [...preload].filter(
      (module) => module.startsWith("compiler/") || deferred.has(module),
    ),
    [],
  );
}
