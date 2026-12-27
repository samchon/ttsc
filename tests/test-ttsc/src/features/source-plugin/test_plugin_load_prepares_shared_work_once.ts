import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import os from "node:os";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { systemTempOutsideProject } from "../../../../../packages/ttsc/src/internal/systemTempOutsideProject";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { GoToolRuns } from "../../../../../packages/ttsc/src/plugin/internal/source/GoToolRuns";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { SourceBuildCachePreparation } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCachePreparation";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { buildSourcePlugin } from "../../../../../packages/ttsc/src/plugin/internal/source/buildSourcePlugin";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import type { waitForPluginBinary } from "../../../../../packages/ttsc/src/plugin/internal/source/waitForPluginBinary";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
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
 * 1. Build three check plugins into the default cache, one after another over one
 *    Go cache. Remove a binary before a load and one during it: each is built
 *    once more. Then load one and all of them unchanged, each time as a process
 *    that holds no binary yet.
 * 2. Compare V8's call counts of the shared preparations, the use times a repeated
 *    load writes, and what one edited source costs (samchon/ttsc#2770, #2772,
 *    #2776, #2779, #2787).
 * 3. Prepare a cache root directly: a Go command, `forget` and a build that waits
 *    for another builder end the sharing, a cache removed during that wait is
 *    created again, a refused root is not shared, and a root the caller named
 *    is left alone.
 * 4. Move the toolchain while Go selects one plugin: the recorded selection of
 *    another, checked before that, is asked again. Write a source at that
 *    moment: the load refuses it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production loader runs whole over real descriptors, sources and the default cache; V8 counts the calls without replacing a function.
 * @evidence contracts/testing.md#independent-expectations One preparation and two evaluator observations follow from the load boundaries. Unchanged sources need no content read and one edited directory needs one.
 * @evidence contracts/testing.md#distinguishing-cases One and three plugins, shared and expired preparation, a build that finds its binary against one that waits for it, a refused root, and roots owned by ttsc, the option and the environment.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: Go and the descriptor runtime are answered here, and the inspector session belongs to this process.
 */
export async function test_plugin_load_prepares_shared_work_once(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const plugins = ["one", "two", "three"];
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["src/index.ts"]}',
      "src/index.ts": "export {};\n",
      "nested/go.mod": "module example.com/nested\n",
      "nested/cmd/tool/main.go": "package main\n",
      "plugins/nested.cjs": "// nested\n",
      "shared.txt": "shared",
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
  /** Runs while the next descriptor does, before it reads the shared file. */
  let evaluating: (() => void) | undefined;
  const evaluator = new AuthoredDescriptorEvaluator(
    (request) => {
      const name = path.basename(request, ".cjs");
      return {
        name,
        hostInputHashes: {},
        ...(name === "nested"
          ? { source: file("nested/cmd/tool"), stage: "transform" }
          : { source: file(name), stage: "check" }),
      };
    },
    () => {
      evaluating?.();
      evaluating = undefined;
      return [file("shared.txt")];
    },
  );
  const go = new AuthoredGoTool(file("sdk"));
  go.authorOverlay();
  const node = go.authorNode();
  let builds = 0;
  /** Runs while the next build does. */
  let meanwhile: (() => void) | undefined;
  /** The Go cache of each build and the binaries published before it began. */
  const begun: [cache: string | undefined, published: number][] = [];
  const binaryName = process.platform === "win32" ? "plugin.exe" : "plugin";
  go.reply = (query) => {
    if (query.binary !== go.binary) return evaluator.answer(query);
    if (query.args[0] !== "build") return undefined;
    ++builds;
    meanwhile?.();
    meanwhile = undefined;
    begun.push([
      query.env.GOCACHE,
      fs
        .readdirSync(binaries)
        .filter((entry) =>
          fs.existsSync(path.join(binaries, entry, binaryName)),
        ).length,
    ]);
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
  // Without its reservations this process reads the cache like a new one.
  const dropUsers = (): void => {
    if (fs.existsSync(binaries))
      for (const entry of fs.readdirSync(binaries))
        fs.rmSync(path.join(binaries, entry, ".binary-users"), {
          force: true,
          recursive: true,
        });
  };
  const load = (names: readonly string[]): string[] => {
    dropUsers();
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
    return loaded.nativePlugins.map(({ binary }) => {
      assert.equal(path.dirname(path.dirname(binary)), binaries);
      assert.equal(fs.existsSync(binary), true);
      return binary;
    });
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
    // Each build finds what the ones before it compiled, such as the packages of
    // ttsc that every plugin takes in.
    assert.deepEqual(
      begun,
      plugins.map((_, index) => [begun[0]![0], index]),
    );
    AuthoredGoTool.settle();
    const stored = load(plugins);
    // A binary removed by hand is built by the next load, and one removed while
    // a later plugin is built by the same load (samchon/ttsc#2864).
    fs.rmSync(stored[0]!);
    assert.deepEqual(load(plugins), stored);
    assert.equal(builds, plugins.length + 1);
    fs.rmSync(stored[1]!);
    meanwhile = () => fs.rmSync(stored[0]!);
    assert.deepEqual(load(plugins), stored);
    assert.equal(builds, plugins.length + 3, "each lost binary is built once");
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
    for (const warm of [single, several])
      assert.equal(warm("readPluginSourceDigest", "readPluginSourceDigest"), 0);
    for (const [script, name, expected] of [
      ["loadProjectPlugins", "prepareDescriptorEvaluator", 1],
      ["PluginDescriptorEvaluationCache", "evaluatorIdentity", 2],
      ["SourceBuildCacheLayout", "maybePruneSourceBuildCaches", 1],
      ["SourceBuildCacheLayout", "markDefaultWorkspaceCacheRoot", undefined],
      ["SourceBuildCacheLayout", "canonicalPluginCacheRoot", undefined],
      ["resolveSourceBuildCachePaths", "resolveSourceBuildCachePaths", 1],
      [
        "javascriptRuntimeCapabilities",
        "javascriptRuntimeCapabilities",
        undefined,
      ],
      // The snapshot, the recorded descriptors and the end of the load.
      ["HostInputObservationPhase", "create", undefined],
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
    assert.equal(
      several("resolvePluginGoModule", "resolvePluginGoModule"),
      2 * plugins.length,
      "the load and the build each find a module once",
    );

    // Discovery and the load share the lookup of a plugin the tsconfig names.
    fs.mkdirSync(file("configured"));
    fs.writeFileSync(file("configured/package.json"), "{}");
    fs.writeFileSync(
      file("configured/tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          plugins: plugins.map((name) => ({
            transform: `../plugins/${name}.cjs`,
          })),
        },
      }),
    );
    await taken();
    go.run(() =>
      loadProjectPlugins({
        binary: "",
        cwd: root,
        env,
        tsconfig: file("configured/tsconfig.json"),
      }),
    );
    assert.equal(
      (await taken())("PluginPackageResolution", "selectPluginRequest"),
      plugins.length,
    );
    AuthoredGoTool.settle();
    load(plugins);

    // A use recorded a moment ago stands for this one; an older one does not.
    const store = path.dirname(binaries);
    const files = (directory: string): string[] =>
      fs
        .readdirSync(directory, { recursive: true, encoding: "utf8" })
        .map((name) => path.join(directory, name));
    const records = ["answers", "descriptors"]
      .flatMap((name) => files(path.join(store, name)))
      .filter((name) => !path.basename(name).startsWith("."));
    const uses = files(binaries).filter(
      (name) => path.basename(name) === ".last-used",
    );
    assert.equal(uses.length, plugins.length);
    const moved = (names: readonly string[], age: number): number => {
      const time = Date.now() - age;
      for (const name of names) {
        if (uses.includes(name)) fs.writeFileSync(name, `${time}\n`);
        fs.utimesSync(name, time / 1000, time / 1000);
      }
      const before = names.map((name) => fs.statSync(name).mtimeMs);
      load(plugins);
      return names.filter(
        (name, index) => fs.statSync(name).mtimeMs !== before[index],
      ).length;
    };
    const minute = 60_000;
    assert.equal(moved([...records, ...uses], minute), 0);
    assert.equal(moved(uses, 60 * minute), uses.length);
    assert.ok(moved(records, 60 * minute) >= plugins.length);

    // One edit is read once for the key and asked of Go once. The copies the
    // selection and the build take prove themselves while they are written.
    fs.appendFileSync(file("one/main.go"), "// edited\n");
    AuthoredGoTool.settle();
    const start = go.commands.length;
    const built = builds;
    const edited = await measure(plugins);
    assert.equal(builds, built + 1);
    assert.equal(
      go.commands.slice(start).filter(([name]) => name === "list").length,
      1,
      "the build takes the selection of its own load",
    );
    assert.ok(edited("SourcePluginWorkspace", "materialize") > 1);
    assert.equal(edited("readPluginSourceDigest", "readPluginSourceDigest"), 1);

    // A descriptor runs for as long as it likes, so the cache root is selected
    // again when its answer is stored and before the builds use it.
    fs.appendFileSync(file("plugins/one.cjs"), "// edited\n");
    AuthoredGoTool.settle();
    const evaluated = await measure(plugins);
    assert.equal(
      evaluated("resolveSourceBuildCachePaths", "resolveSourceBuildCachePaths"),
      3,
    );
    // What it writes reaches the recorded descriptors that follow it.
    fs.appendFileSync(file("plugins/two.cjs"), "// edited\n");
    evaluating = () => fs.writeFileSync(file("shared.txt"), "edited");
    AuthoredGoTool.settle();
    const answered = evaluator.evaluations.length;
    load(plugins);
    assert.deepEqual(
      evaluator.evaluations
        .slice(answered)
        .map(({ command }) => path.basename(command.env.TTSC_PLUGIN_ENTRY!)),
      ["two.cjs", "three.cjs"],
    );

    // The project roots of a build add no search for markers.
    const probes = async (roots: readonly string[]): Promise<number> => {
      await taken();
      Array.from(
        systemTempOutsideProject.candidates(root, roots, [os.tmpdir()]),
      );
      return (await taken())("systemTempOutsideProject", "holdsProjectMarker");
    };
    const searched = await probes([]);
    assert.ok(searched > 0);
    assert.equal(await probes(plugins.map(file)), searched);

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
    const build = (
      wait: typeof waitForPluginBinary,
      cacheDir?: string,
    ): string =>
      go.run(() =>
        buildSourcePlugin({
          baseDir: root,
          cache: cacheDir === undefined ? cache : undefined,
          cacheDir,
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
    const observed = (task: () => void): number => {
      const before = PluginBuildEnvironmentWitness.observations();
      task();
      return PluginBuildEnvironmentWitness.observations() - before;
    };
    const held = observed(() => build(alone));
    assert.ok(held > 0);
    dropUsers();
    assert.equal(
      observed(() => build(alone)),
      held,
      "a lock taken at once adds no check of the toolchain",
    );
    assert.equal(cache.prepare(), shared, "a stored binary keeps the sharing");
    fs.rmSync(binary);
    const lock = `${path.dirname(binary)}.lock`;
    const lease = acquirePluginBuildLock(lock);
    assert.ok(lease);
    let waits = 0;
    const waited = observed(() =>
      assert.equal(
        build(({ binaryPath }) => {
          ++waits;
          fs.writeFileSync(binaryPath, "holder");
          assert.equal(releasePluginBuildLock(lock, lease), true);
          return { outcome: "released" };
        }),
        binary,
      ),
    );
    assert.equal(waits, 1);
    assert.ok(waited > held, "the toolchain is checked again after a wait");
    assert.equal(fs.readFileSync(binary, "utf8"), "holder");
    assert.equal(GoToolRuns.count(), runs, "no Go command ended the sharing");
    assert.notEqual(cache.prepare(), shared, "a wait inside a build ends it");

    // The whole cache can go before a build takes its lock. The build finishes,
    // and only a root of ttsc's own gets its marker again (samchon/ttsc#2813,
    // #2853).
    for (const named of [undefined, file("caller")]) {
      const stored = build(alone, named);
      const top = path.dirname(path.dirname(path.dirname(stored)));
      const key = `${path.dirname(stored)}.lock`;
      fs.rmSync(stored);
      const holder = acquirePluginBuildLock(key);
      assert.ok(holder);
      const before = builds;
      assert.equal(
        build(() => {
          assert.equal(releasePluginBuildLock(key, holder), true);
          fs.rmSync(top, { recursive: true });
          return { outcome: "released" };
        }, named),
        stored,
      );
      assert.equal(builds, before + 1);
      assert.equal(fs.readFileSync(stored, "utf8"), "binary");
      assert.equal(
        fs.existsSync(path.join(top, ".workspace-root")),
        named === undefined,
      );
    }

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

  // A malformed entry of a tsconfig is reported. The language service's entry
  // beside it is not ttsc's (samchon/ttsc#2871).
  for (const entry of [{}, { name: "empty", transform: "" }]) {
    fs.writeFileSync(
      file("malformed.json"),
      JSON.stringify({
        compilerOptions: { plugins: [{ name: "next" }, entry] },
      }),
    );
    assert.throws(
      () =>
        go.run(() =>
          loadProjectPlugins({
            binary: "",
            cwd: root,
            env,
            tsconfig: file("malformed.json"),
          }),
        ),
      /plugin entry is missing a string "transform" field/,
    );
  }

  // 4. The proposal of "nested" shares its observations of the toolchain with
  // the selection that admits it, unless Go ran between the two.
  const pair = ["nested", "two"];
  const answer = go.reply;
  let selections = 0;
  let during: (() => void) | undefined;
  go.reply = (query) => {
    if (
      query.binary === go.binary &&
      query.args[0] === "list" &&
      path.basename(query.cwd).startsWith("ttsc-package-selection-")
    ) {
      ++selections;
      during?.();
      during = undefined;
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
  during = () => fs.writeFileSync(path.join(go.sdk, "VERSION"), "go1.28.0\n");
  assert.equal(
    selected(),
    2,
    "the edited plugin, then the one whose toolchain moved meanwhile",
  );

  // A source written while Go selects is not the one the build was keyed on. The
  // moved toolchain is recorded first, so that Go is asked about "two" alone.
  selected();
  const edit = (): void =>
    fs.appendFileSync(file("two/main.go"), "// edited again\n");
  edit();
  during = edit;
  assert.throws(
    selected,
    (error: Error) =>
      /changed while it was being built/.test(error.message) &&
      error.message.includes(file("two")),
  );
  assert.equal(selected(), 1, "the next load takes the finished edit");
}
