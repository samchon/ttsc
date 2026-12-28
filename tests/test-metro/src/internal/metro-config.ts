import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTransformWorker } from "../../../../packages/metro/src/core/TransformWorker";
import { buildTransformEvidence } from "../../../../packages/metro/src/core/transformEvidence";
import { resolveCompilerEnvironment } from "../../../../packages/unplugin/src/api";
import { TRANSFORM_CACHE_SESSIONS } from "../../../../packages/unplugin/src/core/transform/session/TRANSFORM_CACHE_SESSIONS";
import { TTSC_TRANSFORM_SESSION_ENV } from "../../../../packages/unplugin/src/core/transform/session/TTSC_TRANSFORM_SESSION_ENV";
import { TestMetroRuntime } from "./metro-runtime";

/**
 * A real temp-dir `projectRoot` for config passthrough cases: `withTtsc`
 * prepares the snapshot under the project root (falling back to the working
 * directory), so a config without one would write into the suite's own tree.
 */
function tempProjectRoot(): string {
  return TestProject.tmpdir("ttsc-metro-config-");
}

/** Run `body` as a Metro config process with an environment of its own. */
async function inConfigProcess(
  body: (
    host: Awaited<ReturnType<typeof TestMetroRuntime.configure>> & {
      /** The options the last `withTtsc` call published to the workers. */
      published: () => Record<string, unknown>;
    },
  ) => Promise<void>,
): Promise<void> {
  const host = await TestMetroRuntime.configure();
  await body({
    ...host,
    published: () => JSON.parse(host.environment.TTSC_METRO_OPTIONS!),
  });
}

/** Write a resolvable module and return its absolute path. */
function writeModule(root: string, relative: string, body: string): string {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, "utf8");
  return file;
}

/** Install a fake package under `root`'s `node_modules`, returning its main. */
function writePackage(root: string, name: string, main: string): string {
  const directory = path.join(root, "node_modules", ...name.split("/"));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({
      name: name.split("node_modules/").pop(),
      version: "0.0.0",
      main,
    }),
    "utf8",
  );
  return writeModule(directory, main, "module.exports = {};\n");
}

/**
 * Asserts `withTtsc` preserves the rest of the Metro config: unrelated
 * top-level keys and existing `transformer` fields survive untouched while the
 * adapter adds its Babel transformer, worker wrapper and cache-store wiring.
 */
export async function assertWithTtscPreservesExistingConfig(): Promise<void> {
  await inConfigProcess(async ({ withTtsc }) => {
    const base = {
      projectRoot: tempProjectRoot(),
      resolver: { sourceExts: ["ts", "tsx"] },
      transformer: {
        minifierPath: "metro-minify-terser",
        assetPlugins: ["expo-asset/tools/hashAssetFiles"],
      },
    };
    const config = withTtsc(base);
    assert.equal(config.projectRoot, base.projectRoot);
    assert.deepEqual(config.resolver, base.resolver);
    assert.equal(config.transformer.minifierPath, "metro-minify-terser");
    assert.deepEqual(
      config.transformer.assetPlugins,
      base.transformer.assetPlugins,
    );
    assert.equal(typeof config.transformer.babelTransformerPath, "string");
    // The original object is not mutated in place.
    assert.equal(
      (base.transformer as Record<string, unknown>).babelTransformerPath,
      undefined,
    );
  });
}

/**
 * Asserts `withTtsc` wires the worker transformer wrapper and cache-store
 * wrapper around an existing Metro config without losing the original worker
 * path on repeated wrapping.
 *
 * 1. Wrap a config with no worker or cache stores; assert an absolute `worker.js`
 *    transformerPath and a cache-store factory are installed.
 * 2. Wrap a config carrying an absolute custom transformerPath and explicit cache
 *    stores; assert the custom path is retained in the worker config and the
 *    returned stores are wrappers around the originals.
 * 3. Wrap the returned config again; assert the worker path, original worker path
 *    and wrapped stores are preserved without double wrapping.
 * 4. Change invocation permission and check hits against compiler arguments.
 *
 * @evidence contracts/testing.md#behavioral-verification withTtsc returns an absolute worker.js transformerPath with a metro-transform-worker original path default, retains an absolute custom transformerPath in the internal config key, wraps explicit cache stores while preserving names and original objects, keeps the same worker path, original path, transformer and wrapped store identity on repeated wrapping, and preserves another installed @ttsc/metro copy's matching worker/transformer pair.
 * @evidence contracts/testing.md#independent-expectations The authored worker suffix, absolute custom file path, duplicate package path pair, store name and object identity define every expectation without recomputing adapter behavior.
 * @evidence contracts/testing.md#distinguishing-cases Separates absent worker/cache defaults, an explicit absolute worker path with explicit stores, same-copy repeated wrapping with unchanged or changed permission, and a separately installed adapter copy's worker/transformer pairing.
 * @evidence contracts/testing.md#execution-ownership Unit layer: calls withTtsc from packages/metro source in-process on temporary project roots with fake store objects and an environment of its own; no native compile or Metro host starts.
 */
export async function assertWithTtscWrapsWorkerAndCacheStores(): Promise<void> {
  await inConfigProcess(async ({ environment, withTtsc }) => {
    const projectRoot = tempProjectRoot();
    const base = withTtsc({ projectRoot, transformer: {} });
    assert.equal(path.isAbsolute(base.transformerPath), true);
    assert.match(base.transformerPath, /worker\.js$/);
    assert.equal(
      base.transformer.__ttscMetroOriginalTransformerPath,
      "metro-transform-worker",
    );
    assert.equal(typeof base.cacheStores, "function");

    // Metro's own worker package is found in the project, then beside the
    // project's Metro. A project spelling is resolved, and another package's
    // `worker.js` is not taken for this adapter's.
    const workerOf = (root: string, transformerPath?: string): unknown =>
      withTtsc({ projectRoot: root, transformer: {}, transformerPath })
        .transformer.__ttscMetroOriginalTransformerPath;
    const hoisted = tempProjectRoot();
    const hoistedWorker = writePackage(
      hoisted,
      "metro-transform-worker",
      "index.js",
    );
    assert.equal(workerOf(hoisted), fs.realpathSync(hoistedWorker));
    const nested = tempProjectRoot();
    writePackage(nested, "metro", "index.js");
    const nestedWorker = writePackage(
      nested,
      "metro/node_modules/metro-transform-worker",
      "index.js",
    );
    assert.equal(workerOf(nested), fs.realpathSync(nestedWorker));
    const relativeWorker = writeModule(nested, "own-worker.cjs", "");
    assert.equal(
      workerOf(nested, "./own-worker.cjs"),
      fs.realpathSync(relativeWorker),
    );
    const foreignWorker = writePackage(nested, "foreign", "lib/worker.js");
    assert.equal(workerOf(nested, foreignWorker), foreignWorker);
    const unowned = writeModule(nested, "loose/lib/worker.js", "");
    assert.equal(workerOf(nested, unowned), unowned, "no manifest names it");
    assert.equal(
      workerOf(projectRoot, base.transformerPath),
      "metro-transform-worker",
      "a wrapped worker without its record falls back to Metro's default",
    );

    let cached: unknown = null;
    const rawStore = {
      name: "raw",
      get: () => cached,
      set: (_key: Buffer, value: unknown) => {
        cached = value;
      },
      clear: () => undefined,
    };
    const customWorker = writeModule(
      projectRoot,
      "custom-worker.cjs",
      "exports.transform = async function () { return {}; };\n",
    );
    const wrapped = withTtsc({
      projectRoot,
      transformer: {},
      transformerPath: customWorker,
      cacheStores: [rawStore],
    });
    assert.match(wrapped.transformerPath, /worker\.js$/);
    assert.equal(
      wrapped.transformer.__ttscMetroOriginalTransformerPath,
      customWorker,
    );
    assert.equal(Array.isArray(wrapped.cacheStores), true);
    assert.notEqual(wrapped.cacheStores[0], rawStore);
    assert.equal(wrapped.cacheStores[0].name, "raw");
    assert.equal(
      wrapped.transformer.babelTransformerPath,
      base.transformer.babelTransformerPath,
    );

    const twice = withTtsc(wrapped);
    assert.equal(twice.transformerPath, wrapped.transformerPath);
    assert.equal(
      twice.transformer.__ttscMetroOriginalTransformerPath,
      customWorker,
    );
    assert.equal(twice.cacheStores[0], wrapped.cacheStores[0]);

    const key = Buffer.from("compiler-args");
    environment.TTSC_TSGO_ARGS = '["--strict"]';
    for (const runExternalCode of [true, false]) {
      const args = resolveCompilerEnvironment(
        runExternalCode,
        environment,
      ).TTSC_TSGO_ARGS!;
      const result = {
        unstable_ttscMetroEvidence: buildTransformEvidence([], {
          TTSC_TSGO_ARGS: args,
        }),
      };
      const configured = withTtsc(twice, { runExternalCode });
      await configured.cacheStores[0].set(key, result);
      assert.deepEqual(
        await configured.cacheStores[0].get(key),
        result,
        "effective compiler arguments match",
      );
      assert.equal(
        await twice.cacheStores[0].get(key),
        null,
        "omission preserves inherited arguments",
      );
      const opposite = withTtsc(configured, {
        runExternalCode: !runExternalCode,
      });
      assert.equal(
        await opposite.cacheStores[0].get(key),
        null,
        "changed permission invalidates reuse",
      );
    }
    const inherited = {
      unstable_ttscMetroEvidence: buildTransformEvidence([], {
        TTSC_TSGO_ARGS: environment.TTSC_TSGO_ARGS,
      }),
    };
    await twice.cacheStores[0].set(key, inherited);
    assert.deepEqual(
      await twice.cacheStores[0].get(key),
      inherited,
      "the stores compare with the environment the workers inherit",
    );

    const duplicateRoot = tempProjectRoot();
    const duplicateWorker = writeModule(
      duplicateRoot,
      "node_modules/expo/node_modules/@ttsc/metro/lib/worker.js",
      "exports.transform = async function () { return {}; };\n",
    );
    writeModule(
      duplicateRoot,
      "node_modules/expo/node_modules/@ttsc/metro/package.json",
      JSON.stringify({ name: "@ttsc/metro", version: "0.0.0" }),
    );
    const duplicateTransformer = writeModule(
      duplicateRoot,
      "node_modules/expo/node_modules/@ttsc/metro/lib/transformer.js",
      "exports.transform = async function () { return { ast: {} }; };\n",
    );
    const previous = withTtsc({
      projectRoot: duplicateRoot,
      transformer: { babelTransformerPath: duplicateTransformer },
      transformerPath: duplicateWorker,
    });
    const again = withTtsc(previous);
    assert.equal(again.transformerPath, duplicateWorker);
    assert.equal(
      again.transformer.babelTransformerPath,
      duplicateTransformer,
      "a separately installed adapter copy keeps its matching worker and transformer pair",
    );
  });
}

/**
 * Asserts `withTtsc` publishes resolved options to the worker env so Metro's
 * transformer processes, which never see the `withTtsc` call, can read them,
 * and opens the compile session those processes share.
 */
export async function assertWithTtscPublishesWorkerEnv(): Promise<void> {
  await inConfigProcess(
    async ({ environment, published, sessions, withTtsc }) => {
      const projectRoot = tempProjectRoot();
      withTtsc(
        { projectRoot, transformer: {} },
        { project: "tsconfig.build.json", exclude: ["__tests__"] },
      );
      const configured = published();
      assert.equal(configured.project, "tsconfig.build.json");
      assert.deepEqual(configured.exclude, ["__tests__"]);
      assert.match(String(configured.__snapshotRunId), /^[a-f0-9]{32}$/);
      assert.equal(sessions(), 1);

      // A worker reads both from the environment it inherits.
      const worker = createTransformWorker({
        ...environment,
        [TTSC_TRANSFORM_SESSION_ENV]: projectRoot,
      });
      assert.equal(worker.options().snapshotRunId, configured.__snapshotRunId);
      assert.equal(worker.options().ttsc.project, "tsconfig.build.json");
      assert.equal(
        TRANSFORM_CACHE_SESSIONS.get(worker.generations),
        projectRoot,
      );
      assert.equal(
        TRANSFORM_CACHE_SESSIONS.has(
          createTransformWorker(environment).generations,
        ),
        false,
        "without a session a worker compiles for itself",
      );

      // No options still publishes the private run handshake, never undefined.
      withTtsc({ projectRoot, transformer: {} });
      const defaults = published();
      assert.deepEqual(Object.keys(defaults), ["__snapshotRunId"]);
      assert.match(String(defaults.__snapshotRunId), /^[a-f0-9]{32}$/);
      assert.equal(sessions(), 2);
    },
  );
}

/**
 * Asserts withTtsc adds a `transformer` block even when the input config has
 * none: spreading an absent `transformer` must not crash and must still yield a
 * valid `babelTransformerPath`, while unrelated top-level keys survive.
 */
export async function assertWithTtscAddsTransformerWhenAbsent(): Promise<void> {
  await inConfigProcess(async ({ withTtsc }) => {
    const projectRoot = tempProjectRoot();
    const config = withTtsc({ projectRoot });
    assert.equal(config.projectRoot, projectRoot);
    assert.equal(typeof config.transformer.babelTransformerPath, "string");
    assert.match(config.transformer.babelTransformerPath, /transformer\.js$/);
  });
}

/**
 * Verifies a transformer the config already declared is chained, in every
 * spelling a config can carry it.
 *
 * `withTtsc` set that one field and read nothing, so a project that had
 * configured its own transformer lost it on the line that adopted this package.
 * Everything else survived — the config and its `transformer` are both spread
 * through — which is what made the loss hard to see (samchon/ttsc#1321).
 * `react-native-svg-transformer`'s whole installation is that single
 * assignment, and losing it fails nothing: `.svg` is not TypeScript, so the
 * ttsc pass hands it to its upstream, and the upstream became the auto-detected
 * Expo default. Green build, wrong components.
 *
 * Chaining is decided on the resolved module, never on the string. Metro
 * resolves this value from the project while the worker resolves
 * `upstreamTransformer` from inside `@ttsc/metro`, so a spelling left relative
 * is looked for where it is not — turning a transformer that used to be ignored
 * into a build that fails outright. Resolving first also lets the
 * self-reference guard recognise this package when a caller named it as a
 * specifier rather than a path, which no string comparison could.
 *
 * The refusals matter as much as the adoptions. The worker options are
 * process-global, so a copy of this package adopted as its own upstream reads
 * the same `TTSC_METRO_OPTIONS`, finds itself named there, and recurses until
 * the stack ends.
 *
 * 1. Drive every spelling of a third-party transformer through `withTtsc`.
 * 2. Drive every spelling that names this package, which must never be adopted.
 * 3. Wrap a chained config again, with and without a newer transformer. Wrap one
 *    with an explicit upstream again, with and without another.
 * 4. Read each result back out of `TTSC_METRO_OPTIONS`, which is what Metro's
 *    workers actually consult.
 */
export async function assertWithTtscChainsAnExistingTransformer(): Promise<void> {
  await inConfigProcess(async ({ published, withTtsc }) => {
    // An absolute path, which is what `require.resolve` produces and what
    // almost every real config carries.
    const absoluteRoot = tempProjectRoot();
    const absolute = writeModule(
      absoluteRoot,
      "vendor/svg-transformer.cjs",
      "module.exports = {};\n",
    );
    const config = withTtsc({
      projectRoot: absoluteRoot,
      transformer: { babelTransformerPath: absolute },
    });
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(absolute),
      "the transformer the config already named must become the upstream",
    );
    assert.notEqual(
      config.transformer.babelTransformerPath,
      fs.realpathSync(absolute),
      "and this package's transformer must be the one Metro loads",
    );

    // A project-relative spelling has to be anchored to the project. Left as
    // written it would be looked for inside `@ttsc/metro`, where it is not.
    const relativeRoot = tempProjectRoot();
    const relativeTarget = writeModule(
      relativeRoot,
      "local-transformer.cjs",
      "module.exports = {};\n",
    );
    withTtsc({
      projectRoot: relativeRoot,
      transformer: { babelTransformerPath: "./local-transformer.cjs" },
    });
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(relativeTarget),
      "a project-relative path must be anchored to the project before it travels",
    );

    // A bare specifier is a package name. Resolving it from the project is what
    // makes it work under pnpm, where this package lives in a virtual store and
    // walking up from it never reaches the project's own `node_modules`.
    const bareRoot = tempProjectRoot();
    const bareTarget = writePackage(
      bareRoot,
      "react-native-svg-transformer",
      "index.js",
    );
    withTtsc({
      projectRoot: bareRoot,
      transformer: { babelTransformerPath: "react-native-svg-transformer" },
    });
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(bareTarget),
      "a bare specifier must be resolved from the project, not from this package",
    );

    // Nothing resolvable: hand the spelling on untouched. It may still resolve
    // in the worker, and if it does not, the upstream loader names it in an
    // error, which is more legible than a path invented here.
    withTtsc({
      projectRoot: tempProjectRoot(),
      transformer: { babelTransformerPath: "no-such-transformer-anywhere" },
    });
    assert.equal(
      published().upstreamTransformer,
      "no-such-transformer-anywhere",
      "an unresolvable specifier must travel exactly as written",
    );

    // An explicit option is the caller saying it outright, so it wins.
    withTtsc(
      {
        projectRoot: absoluteRoot,
        transformer: { babelTransformerPath: absolute },
      },
      { upstreamTransformer: "explicit-upstream" },
    );
    assert.equal(
      published().upstreamTransformer,
      "explicit-upstream",
      "an explicit upstreamTransformer must win over the config's value",
    );

    // A config with nothing declared still auto-detects, which is the whole
    // point of the candidate list.
    for (const transformer of [undefined, { babelTransformerPath: "" }]) {
      withTtsc({ projectRoot: tempProjectRoot(), transformer });
      assert.equal(
        published().upstreamTransformer,
        undefined,
        "a config with no transformer must still auto-detect",
      );
    }

    // Wrapping twice must not make this transformer its own upstream.
    const once = withTtsc({ projectRoot: tempProjectRoot() });
    const twice = withTtsc(once);
    assert.equal(
      published().upstreamTransformer,
      undefined,
      "a doubly wrapped config must not delegate into this package's own transformer",
    );
    assert.equal(
      twice.transformer.babelTransformerPath,
      once.transformer.babelTransformerPath,
      "and the transformer Metro loads is unchanged",
    );

    // The transformer the first wrap replaced is no longer in the config's own
    // field, so a later wrap must remember it (samchon/ttsc#2387).
    withTtsc(withTtsc(config));
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(absolute),
      "wrapping again must keep the chained transformer",
    );
    const explicit = withTtsc(config, {
      upstreamTransformer: "explicit-upstream",
    });
    assert.equal(published().upstreamTransformer, "explicit-upstream");
    // The explicit choice is remembered like a chained transformer, and an
    // empty option chooses nothing.
    for (const options of [undefined, { upstreamTransformer: "" }]) {
      withTtsc(withTtsc(explicit, options), options);
      assert.equal(published().upstreamTransformer, "explicit-upstream");
    }
    withTtsc(explicit, { upstreamTransformer: "later-upstream" });
    assert.equal(published().upstreamTransformer, "later-upstream");
    const replacement = writeModule(
      absoluteRoot,
      "vendor/later-transformer.cjs",
      "module.exports = {};\n",
    );
    const changed = withTtsc({
      ...config,
      transformer: { ...config.transformer, babelTransformerPath: replacement },
    });
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(replacement),
      "a transformer named after the first wrap replaces the remembered one",
    );
    assert.equal(
      changed.transformer.babelTransformerPath,
      once.transformer.babelTransformerPath,
      "and this package's transformer is the one Metro loads again",
    );

    // An empty option asks for detection, which starts at the config.
    withTtsc(
      {
        projectRoot: absoluteRoot,
        transformer: { babelTransformerPath: absolute },
      },
      { upstreamTransformer: "" },
    );
    assert.equal(published().upstreamTransformer, fs.realpathSync(absolute));

    // A second installed copy of this package must be refused too, and this is
    // the row that matters most: adopted, it would recurse into itself on every
    // file. A directory comparison cannot see it, because a differently hoisted
    // `node_modules` is a different directory; the owning `package.json` is
    // what identifies it.
    const duplicateRoot = tempProjectRoot();
    const duplicate = writePackage(
      duplicateRoot,
      "expo/node_modules/@ttsc/metro",
      "lib/transformer.js",
    );
    withTtsc({
      projectRoot: duplicateRoot,
      transformer: { babelTransformerPath: duplicate },
    });
    assert.equal(
      published().upstreamTransformer,
      undefined,
      "another installed copy of @ttsc/metro must never become the upstream",
    );

    // The same package named as a specifier rather than a path. Judging the
    // string would adopt it; judging the resolved module refuses it.
    const specifierRoot = tempProjectRoot();
    writePackage(specifierRoot, "@ttsc/metro", "lib/transformer.js");
    withTtsc({
      projectRoot: specifierRoot,
      transformer: { babelTransformerPath: "@ttsc/metro" },
    });
    assert.equal(
      published().upstreamTransformer,
      undefined,
      "naming this package as a specifier must be refused like naming its path",
    );

    // A third-party module that merely happens to be named `transformer.js` is
    // not ours, and refusing it would drop the very transformer this feature
    // exists to keep.
    const lookalikeRoot = tempProjectRoot();
    const lookalike = writePackage(
      lookalikeRoot,
      "some-other-transformer",
      "lib/transformer.js",
    );
    withTtsc({
      projectRoot: lookalikeRoot,
      transformer: { babelTransformerPath: lookalike },
    });
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(lookalike),
      "a foreign module named transformer.js must still be chained",
    );
    const alone = writeModule(
      tempProjectRoot(),
      "lib/transformer.js",
      "module.exports = {};\n",
    );
    withTtsc({
      projectRoot: lookalikeRoot,
      transformer: { babelTransformerPath: alone },
    });
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(alone),
      "and so must one that no package owns",
    );
  });
}

/**
 * Asserts `withTtsc` resolves the automatic upstream candidates and an explicit
 * `upstreamTransformer` package name from the project, not from this package.
 *
 * The worker's own lookup is rooted in `@ttsc/metro`, which under pnpm or a
 * linked workspace sits outside the app's `node_modules` ancestry and cannot
 * see a transformer only the app installed. The config process knows the
 * project, so it publishes the absolute path it resolved.
 */
export async function assertWithTtscResolvesUpstreamFromTheProject(): Promise<void> {
  await inConfigProcess(async ({ published, withTtsc }) => {
    const autoRoot = tempProjectRoot();
    const autoTarget = writePackage(
      autoRoot,
      "@react-native/metro-babel-transformer",
      "index.js",
    );
    const detected = withTtsc({ projectRoot: autoRoot });
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(autoTarget),
      "an automatic candidate only the app installed must be found from the project",
    );
    withTtsc(detected);
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(autoTarget),
      "wrapping again must detect from the project again",
    );

    const explicitRoot = tempProjectRoot();
    const explicitTarget = writePackage(
      explicitRoot,
      "app-upstream",
      "main.js",
    );
    withTtsc(
      { projectRoot: explicitRoot },
      { upstreamTransformer: "app-upstream" },
    );
    assert.equal(
      published().upstreamTransformer,
      fs.realpathSync(explicitTarget),
      "an explicit package name must resolve from the project",
    );

    withTtsc(
      { projectRoot: tempProjectRoot() },
      { upstreamTransformer: "no-such-upstream-anywhere" },
    );
    assert.equal(
      published().upstreamTransformer,
      "no-such-upstream-anywhere",
      "an unresolvable explicit name travels as written for the worker to name",
    );

    withTtsc({ projectRoot: tempProjectRoot() });
    assert.equal(
      published().upstreamTransformer,
      undefined,
      "with no candidate installed the worker's own probe still reports it",
    );
  });
}
