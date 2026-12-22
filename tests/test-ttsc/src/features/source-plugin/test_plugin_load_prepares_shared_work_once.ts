import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { GoToolRuns } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolRuns";
import { SourceBuildCachePreparation } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCachePreparation";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { buildSourcePlugin } from "../../../../../packages/ttsc/src/plugin/internal/source/buildSourcePlugin";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import type { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies an unchanged load prepares what its plugins share as often for three
 * plugins as for one.
 *
 * Every plugin of a load has the same descriptor runtime and the same cache
 * root. Preparing them for each plugin again changes no result, so only the
 * number of preparations shows the regression (samchon/ttsc#2482).
 *
 * 1. Build three check plugins into the default cache, then load one and all of
 *    them unchanged, each time as a process that holds no binary yet.
 * 2. Compare V8's call counts of the shared preparations.
 * 3. Prepare a cache root directly: a Go command, `forget` and a build that
 *    waits for another builder end the sharing, a refused root is not shared,
 *    and a root the caller named is left alone.
 * 4. Move the toolchain while Go selects one plugin: the recorded selection of
 *    another, checked before that, is asked again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production loader runs whole over real descriptors, sources and the default cache; V8 counts the calls without replacing a function.
 * @evidence contracts/testing.md#independent-expectations One preparation and two evaluator observations, one at each end, follow from the contract; the other counts must not depend on the number of plugins.
 * @evidence contracts/testing.md#distinguishing-cases One and three plugins, shared and expired preparation, a build that finds its binary against one that waits for it, a refused root, and roots owned by ttsc, the option and the environment.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: Go and the descriptor runtime are answered here, and the inspector session belongs to this process.
 */
export async function test_plugin_load_prepares_shared_work_once(): Promise<void> {
  const plugins = ["one", "two", "three"];
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["src/index.ts"]}',
      "src/index.ts": "export {};\n",
      "nested/go.mod": "module example.com/nested\n",
      "nested/cmd/tool/main.go": "package main\n",
      "plugins/nested.cjs": "// nested\n",
      ...Object.fromEntries(
        plugins.flatMap((name) => [
          [`${name}/go.mod`, `module example.com/${name}\n`],
          [`${name}/main.go`, "package main\n"],
          [`plugins/${name}.cjs`, `// ${name}\n`],
        ]),
      ),
    }),
  );
  const file = (name: string): string => path.join(root, ...name.split("/"));
  fs.mkdirSync(file("node_modules"));
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    file("node_modules/typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const evaluator = new AuthoredDescriptorEvaluator((request) => {
    const name = path.basename(request, ".cjs");
    return {
      name,
      hostInputHashes: {},
      ...(name === "nested"
        ? { source: file("nested/cmd/tool"), stage: "transform" }
        : { source: file(name), stage: "check" }),
    };
  });
  const go = new AuthoredGoTool(file("sdk"));
  go.authorOverlay();
  const node = go.authorNode();
  let builds = 0;
  go.reply = (query) => {
    if (query.binary !== go.binary) return evaluator.answer(query);
    if (query.args[0] !== "build") return undefined;
    ++builds;
    fs.writeFileSync(
      path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
      "binary",
    );
    return {};
  };
  AuthoredGoTool.settle();
  const env = SidecarEnvironment.merge(process.env, {
    CGO_ENABLED: "0",
    GOCACHE: undefined,
    GOENV: "off",
    GOFLAGS: undefined,
    GOTOOLCHAIN: "local",
    TTSC_CACHE_DIR: undefined,
    TTSC_GO_BINARY: go.binary,
    TTSC_GO_CACHE_DIR: file("go-cache"),
    TTSC_NODE_BINARY: node,
    TTSC_TSGO_BINARY: undefined,
    TTSC_TSGO_SOURCE: undefined,
  });
  const binaries = file("node_modules/.cache/ttsc/plugins");
  const load = (names: readonly string[]): void => {
    // Without its reservations this process reads the cache like a new one.
    if (fs.existsSync(binaries))
      for (const entry of fs.readdirSync(binaries))
        fs.rmSync(path.join(binaries, entry, ".binary-users"), {
          force: true,
          recursive: true,
        });
    const loaded = go.run(() =>
      loadProjectPlugins({
        binary: "",
        cwd: root,
        entries: names.map((name) => ({ transform: `./plugins/${name}.cjs` })),
        env,
        tsconfig: file("tsconfig.json"),
      }),
    );
    assert.equal(loaded.nativePlugins.length, names.length);
    for (const { binary } of loaded.nativePlugins)
      assert.equal(path.dirname(path.dirname(binary)), binaries);
  };

  const session = new Session();
  session.connect();
  try {
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: false,
    });
    const taken = async () => {
      const { result } = await session.post("Profiler.takePreciseCoverage");
      return (script: string, name: string): number =>
        result
          .filter(({ url }) =>
            url.replaceAll("\\", "/").endsWith(`/${script}.ts`),
          )
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === name)
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
    };

    // 1. Everything is stored after the first load.
    load(plugins);
    assert.equal(builds, plugins.length);
    AuthoredGoTool.settle();
    load(plugins);
    const commands = go.commands.length;
    const measure = async (names: readonly string[]) => {
      await taken();
      load(names);
      return taken();
    };
    const single = await measure(["one"]);
    const several = await measure(plugins);
    assert.equal(
      go.commands.length,
      commands,
      "an unchanged load starts nothing",
    );

    // 2. The number of plugins decides none of these.
    for (const [script, name, expected] of [
      ["loadProjectPlugins", "prepareDescriptorEvaluator", 1],
      ["PluginDescriptorEvaluationCache", "evaluatorIdentity", 2],
      ["SourceBuildCacheLayout", "maybePruneSourceBuildCaches", 1],
      ["SourceBuildCacheLayout", "markDefaultWorkspaceCacheRoot", undefined],
      ["SourceBuildCacheLayout", "canonicalPluginCacheRoot", undefined],
      [
        "resolveSourceBuildCachePaths",
        "resolveSourceBuildCachePaths",
        undefined,
      ],
      [
        "javascriptRuntimeCapabilities",
        "javascriptRuntimeCapabilities",
        undefined,
      ],
    ] as const) {
      const count = single(script, name);
      assert.ok(count > 0, `${name} must be observed`);
      assert.equal(several(script, name), count, name);
      if (expected !== undefined) assert.equal(count, expected, name);
    }
    assert.equal(
      several("PluginDescriptorEvaluationCache", "entry"),
      plugins.length,
      "each descriptor still has its own record",
    );

    // 3. How long one preparation stands, and whose root it touches.
    const marks = async (): Promise<number> =>
      (await taken())(
        "SourceBuildCacheLayout",
        "markDefaultWorkspaceCacheRoot",
      );
    const request = { cacheDir: undefined, env, projectRoot: root };
    const cache = new SourceBuildCachePreparation(request);
    await taken();
    const prepared = cache.prepare();
    assert.deepEqual(prepared, {
      managed: true,
      managesGoBuildCache: false,
      pluginRoot: binaries,
    });
    assert.equal(cache.prepare(), prepared);
    assert.equal(await marks(), 1);
    GoToolRuns.begin();
    cache.prepare();
    cache.prepare();
    assert.equal(await marks(), 1, "a Go command ends the sharing once");
    cache.forget();
    cache.prepare();
    assert.equal(await marks(), 1, "so does a wait");

    // The build itself ends it when it waits, and only then.
    const build = (wait: typeof waitForPluginBinary): string =>
      go.run(() =>
        buildSourcePlugin({
          baseDir: root,
          cache,
          env,
          overlayDirs: [],
          pluginName: "one",
          quiet: true,
          source: file("one"),
          tsgoVersion: "unit",
          ttscVersion: "unit",
          wait,
        }),
      );
    const alone = (): never => assert.fail("nobody holds the key");
    const binary = build(alone);
    AuthoredGoTool.settle();
    build(alone);
    const runs = GoToolRuns.count();
    const shared = cache.prepare();
    build(alone);
    assert.equal(cache.prepare(), shared, "a stored binary keeps the sharing");
    fs.rmSync(binary);
    const lock = `${path.dirname(binary)}.lock`;
    const lease = acquirePluginBuildLock(lock);
    assert.ok(lease);
    let waits = 0;
    assert.equal(
      build(({ binaryPath }) => {
        ++waits;
        fs.writeFileSync(binaryPath, "holder");
        assert.equal(releasePluginBuildLock(lock, lease), true);
        return { outcome: "released" };
      }),
      binary,
    );
    assert.equal(waits, 1);
    assert.equal(fs.readFileSync(binary, "utf8"), "holder");
    assert.equal(GoToolRuns.count(), runs, "no Go command ended the sharing");
    assert.notEqual(cache.prepare(), shared, "a wait inside a build ends it");

    const own = SidecarEnvironment.merge(env, { TTSC_GO_CACHE_DIR: undefined });
    assert.equal(
      new SourceBuildCachePreparation({ ...request, env: own }).prepare()
        .managesGoBuildCache,
      true,
    );
    await taken();
    for (const named of [
      { ...request, cacheDir: "named", env: own },
      {
        ...request,
        env: SidecarEnvironment.merge(own, { TTSC_CACHE_DIR: "named" }),
      },
    ])
      assert.deepEqual(new SourceBuildCachePreparation(named).prepare(), {
        managed: false,
        managesGoBuildCache: false,
        pluginRoot: file("named/plugins"),
      });
    assert.equal(await marks(), 0);
    assert.equal(fs.existsSync(file("named")), false, "nothing is created");

    fs.renameSync(binaries, file("binaries"));
    fs.writeFileSync(binaries, "");
    const refused = new SourceBuildCachePreparation(request);
    for (const attempt of [1, 2])
      assert.throws(() => refused.prepare(), /EEXIST/, `attempt ${attempt}`);
    fs.rmSync(binaries);
    fs.renameSync(file("binaries"), binaries);
    assert.equal(refused.prepare().pluginRoot, binaries);
  } finally {
    try {
      await session.post("Profiler.stopPreciseCoverage");
      await session.post("Profiler.disable");
    } finally {
      session.disconnect();
    }
  }

  // 4. The proposal of "nested" shares its observations of the toolchain with
  // the selection that admits it, unless Go ran between the two.
  const pair = ["nested", "two"];
  const answer = go.reply;
  let selections = 0;
  let upgrade = false;
  go.reply = (query) => {
    if (
      query.binary === go.binary &&
      query.args[0] === "list" &&
      path.basename(query.cwd).startsWith("ttsc-package-selection-")
    ) {
      ++selections;
      if (upgrade) fs.writeFileSync(path.join(go.sdk, "VERSION"), "go1.28.0\n");
      upgrade = false;
    }
    return answer(query);
  };
  const selected = (): number => {
    AuthoredGoTool.settle();
    selections = 0;
    load(pair);
    return selections;
  };
  assert.ok(selected() >= 2, "a nested package is proposed, then admitted");
  selected();
  assert.equal(selected(), 0, "every selection is recorded");
  fs.appendFileSync(file("two/main.go"), "// edited\n");
  upgrade = true;
  assert.equal(
    selected(),
    2,
    "the edited plugin, then the one whose toolchain moved meanwhile",
  );
}
