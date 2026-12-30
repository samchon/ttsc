import type {
  BuildOptions,
  Plugin as EsbuildPlugin,
  PluginBuild,
  ResolveResult,
} from "esbuild";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { isTransformTarget } from "../../../../packages/unplugin/src/core/isTransformTarget";
import { installViteDependencyScanPlugins } from "../../../../packages/unplugin/src/core/vite/installViteDependencyScanPlugins";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies optimizer registration preserves host options and transforms only
 * source modules owned by ttsc.
 *
 * The scanner has its own plugin population; registering there must preserve
 * user hooks and environment settings without enabling disabled discovery.
 *
 * 1. Install into shared and independent Rolldown environment settings, invoke
 *    their registered transforms and verify existing hooks remain callable.
 * 2. Deliver TypeScript, declarations, dependency and wrapper ids; assert
 *    transformation, pass-through and failure identity.
 * 3. Check esbuild options remain intact and build or disabled-discovery settings
 *    receive no additional scanner.
 * 4. Set up both esbuild plugins on a supplied scan build. Assert each request
 *    handed to the host, each result it keeps or moves to a transformed node, a
 *    request repeated inside itself, and the edge back to the original. Set
 *    them up on a dependency bundle and assert ordinary transformed text, its
 *    inline map, and the modules left to the host.
 *
 * @evidence contracts/testing.md#behavioral-verification Invokes registered Rolldown and esbuild callbacks and original hooks, checking transformed code, exact host requests, returned nodes and loaders, failure identity, deduplication and preservation of optimizer settings.
 * @evidence contracts/testing.md#independent-expectations Authored source and transformed text, esbuild's documented hook arguments and results, callback counts and user option identities specify the scanner handoff independently of its implementation.
 * @evidence contracts/testing.md#distinguishing-cases Covers shared and independent environments, prior hook arrays, absent hook lists, TS and queried ids, declarations, node_modules, wrappers, unchanged output, rejection, build mode and every disabled-discovery form. Esbuild rows separate scan from bundle, every refused resolution, recursion from a different request, host loaders, a removed file and mapped from unmapped text.
 * @evidence contracts/testing.md#execution-ownership This discoverable unit invokes authored configuration and supplies the build object esbuild passes to a plugin; no bundler, compiler or process runs. TestProject owns the temporary sources.
 */
export async function test_vite_dependency_scan_preserves_optimizer_ownership(): Promise<void> {
  let priorCalls = 0;
  const prior = {
    name: "prior-optimizer",
    transform: () => {
      priorCalls += 1;
      return "prior";
    },
  };
  const include = ["kept"];
  const exclude = ["excluded"];
  const options = {
    include,
    exclude,
    rolldownOptions: { plugins: [prior] as unknown },
  };
  const other = { rolldownOptions: {} as { plugins?: unknown } };
  const delivered: [string, string][] = [];
  const failure = new Error("compile failure");
  installViteDependencyScanPlugins(
    {
      command: "serve",
      optimizeDeps: options,
      environments: {
        client: { optimizeDeps: options },
        linked: { optimizeDeps: { rolldownOptions: options.rolldownOptions } },
        ssr: { optimizeDeps: other },
      },
    },
    isTransformTarget,
    async (source, file) => {
      delivered.push([source, file]);
      if (source === "fail") throw failure;
      if (source === "unchanged") return;
      return { code: 'import "injected/deep";\n' };
    },
    "rolldown",
  );
  const plugins = options.rolldownOptions.plugins as [
    (typeof prior)[],
    {
      transform: (source: string, file: string) => Promise<unknown>;
    },
  ];
  assert.equal(plugins.length, 2, "a shared settings object gets one scanner");
  assert.equal(plugins[0][0], prior);
  assert.equal(plugins[0][0]!.transform(), "prior");
  assert.equal(priorCalls, 1);
  assert.equal(options.include, include);
  assert.equal(options.exclude, exclude);
  assert.deepEqual(
    await plugins[1].transform("source", "/workspace/main.ts?t=1"),
    {
      code: 'import "injected/deep";\n',
    },
  );
  assert.deepEqual(delivered, [["source", "/workspace/main.ts"]]);
  const ledger = new TestFailureLedger();
  for (const file of [
    "/workspace/types.d.ts",
    "/workspace/types.d.mts",
    "/workspace/node_modules/lib/index.ts",
    "/workspace/main.ts?raw",
    "/workspace/main.ts?worker",
    "/workspace/main.js",
    "\0virtual.ts",
  ]) {
    await ledger.rowAsync(`rolldown skip ${file}`, async () => {
      assert.equal(await plugins[1].transform("excluded", file), undefined);
    });
  }
  ledger.throwIfFailed("rolldown dependency scan excluded-id rows failed");
  assert.equal(delivered.length, 1);
  assert.equal(
    await plugins[1].transform("unchanged", "/workspace/main.ts"),
    undefined,
  );
  await assert.rejects(
    plugins[1].transform("fail", "/workspace/main.ts"),
    (error) => error === failure,
  );
  const otherPlugins = other.rolldownOptions.plugins as typeof plugins;
  assert.equal(otherPlugins.length, 1);

  const original: EsbuildPlugin = { name: "user", setup() {} };
  const esbuildOptions: BuildOptions = {
    define: { KEPT: "true" },
    plugins: [original],
    loader: { ".ts": "ts" },
  };
  const dormantRolldown = { plugins: [prior] as unknown };
  const esbuildSettings = { esbuildOptions, rolldownOptions: dormantRolldown };
  installViteDependencyScanPlugins(
    { command: "serve", optimizeDeps: esbuildSettings },
    isTransformTarget,
    async () => undefined,
    "esbuild",
  );
  assert.equal(esbuildSettings.esbuildOptions, esbuildOptions);
  assert.equal(esbuildOptions.plugins!.length, 3);
  assert.equal(esbuildOptions.plugins![1], original);
  assert.deepEqual(
    dormantRolldown.plugins,
    [prior],
    "unused backend options do not select the scanner",
  );
  assert.deepEqual(esbuildOptions.define, { KEPT: "true" });
  assert.deepEqual(esbuildOptions.loader, { ".ts": "ts" });

  const disabledLedger = new TestFailureLedger();
  for (const setting of [
    { noDiscovery: true },
    { disabled: true as const },
    { disabled: "dev" as const },
  ]) {
    disabledLedger.row(`disabled ${JSON.stringify(setting)}`, () => {
      const untouched = { ...setting, esbuildOptions: { plugins: [original] } };
      installViteDependencyScanPlugins(
        { command: "serve", optimizeDeps: untouched },
        isTransformTarget,
        async () => undefined,
        "esbuild",
      );
      assert.deepEqual(untouched.esbuildOptions.plugins, [original]);
    });
  }
  disabledLedger.throwIfFailed("disabled discovery rows failed");
  const build = { esbuildOptions: { plugins: [original] } };
  installViteDependencyScanPlugins(
    { command: "build", optimizeDeps: build },
    isTransformTarget,
    async () => undefined,
    "esbuild",
  );
  assert.deepEqual(build.esbuildOptions.plugins, [original]);

  await assertEsbuildScanner();
  await assertEsbuildBundle();
}

type OnResolve = Parameters<PluginBuild["onResolve"]>;
type OnLoad = Parameters<PluginBuild["onLoad"]>;
type OnResolveArgs = Parameters<OnResolve[1]>[0];
type OnLoadArgs = Parameters<OnLoad[1]>[0];

/** The hooks both esbuild plugins register on a build with `initial` options. */
async function esbuildHooks(
  initial: BuildOptions,
  transform: Parameters<typeof installViteDependencyScanPlugins>[2],
  resolve: PluginBuild["resolve"] = async () =>
    assert.fail("nothing is resolved"),
): Promise<{ resolvers: OnResolve[]; loaders: OnLoad[] }> {
  const esbuildOptions: BuildOptions = {};
  installViteDependencyScanPlugins(
    { command: "serve", optimizeDeps: { esbuildOptions } },
    isTransformTarget,
    transform,
    "esbuild",
  );
  const resolvers: OnResolve[] = [];
  const loaders: OnLoad[] = [];
  for (const plugin of esbuildOptions.plugins!)
    await plugin.setup({
      initialOptions: initial,
      onResolve: (...hook: OnResolve) => void resolvers.push(hook),
      onLoad: (...hook: OnLoad) => void loaders.push(hook),
      resolve,
    } as unknown as PluginBuild);
  return { resolvers, loaders };
}

/** The scan adds the transformed node of each owned source beside its original. */
async function assertEsbuildScanner(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-unplugin-scan-");
  const file = path.join(root, "main.ts");
  const view = path.join(root, "view.tsx");
  fs.writeFileSync(file, "authored");
  fs.writeFileSync(view, "view");
  const found = (over: Partial<ResolveResult> = {}): ResolveResult => ({
    errors: [],
    warnings: [],
    path: file,
    external: false,
    sideEffects: true,
    namespace: "file",
    suffix: "",
    pluginData: "host data",
    ...over,
  });
  let answer: ResolveResult | Error = found();
  let nested: (() => Promise<unknown>) | undefined;
  const asked: unknown[] = [];
  const transformed: [string, string][] = [];
  const initial: BuildOptions = {
    stdin: { contents: "" },
    loader: { ".mts": "text", ".cts": "js" },
  };
  const { resolvers, loaders } = await esbuildHooks(
    initial,
    async (source, id) => {
      transformed.push([source, id]);
      return source === "authored" ? { code: "changed" } : undefined;
    },
    async (id, options) => {
      asked.push([id, options]);
      await nested?.();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  );
  assert.equal(resolvers.length, 2, "the scan registers its two resolvers");
  assert.equal(loaders.length, 1, "and no bundle transform");
  const [[original, toOriginal], [every, toTransformed]] = resolvers as [
    OnResolve,
    OnResolve,
  ];
  const [owned, load] = loaders[0]!;
  const request = (over: Partial<OnResolveArgs> = {}): OnResolveArgs => ({
    path: "./main",
    importer: path.join(root, "index.html"),
    namespace: "",
    resolveDir: root,
    kind: "import-statement",
    pluginData: "importer data",
    with: {},
    ...over,
  });

  // An owned source keeps what the host resolved and moves to the scan's nodes.
  assert.equal(every.filter.test("anything"), true);
  assert.equal(every.namespace, undefined);
  const scanLedger = new TestFailureLedger();
  for (const namespace of ["", "file", "ttsc-dependency-scan"]) {
    await scanLedger.rowAsync(
      `importer namespace ${JSON.stringify(namespace)}`,
      async () => {
        asked.length = 0;
        assert.deepEqual(
          await toTransformed(request({ namespace })),
          { ...found(), namespace: "ttsc-dependency-scan", pluginData: answer },
          `importer namespace ${JSON.stringify(namespace)}`,
        );
        assert.deepEqual(asked, [
          [
            "./main",
            {
              importer: path.join(root, "index.html"),
              resolveDir: root,
              namespace: "file",
              kind: "import-statement",
              pluginData: "importer data",
              with: {},
            },
          ],
        ]);
      },
    );
  }
  asked.length = 0;
  assert.equal(
    await toTransformed(request({ namespace: "another-plugin" })),
    undefined,
    "another plugin's importer stays that plugin's",
  );
  assert.deepEqual(asked, []);

  // What the scan does not own is handed back exactly as the host resolved it.
  for (const [label, over] of [
    ["an error", { errors: [{ text: "missing" }] as never }],
    ["an external module", { external: true }],
    ["another namespace", { namespace: "virtual" }],
    ["a script", { path: path.join(root, "main.js") }],
    ["a declaration", { path: path.join(root, "main.d.ts") }],
    ["a host wrapper", { suffix: "?raw" }],
    ["a text loader", { path: path.join(root, "main.mts") }],
  ] as [string, Partial<ResolveResult>][]) {
    await scanLedger.rowAsync(`pass through ${label}`, async () => {
      answer = found(over);
      assert.equal(await toTransformed(request()), answer, label);
    });
  }
  for (const [label, over] of [
    ["an ordinary query", { suffix: "?t=1" }],
    ["a script loader", { path: path.join(root, "main.cts") }],
  ] as [string, Partial<ResolveResult>][]) {
    await scanLedger.rowAsync(`transform ${label}`, async () => {
      answer = found(over);
      assert.equal(
        (await toTransformed(request()))?.namespace,
        "ttsc-dependency-scan",
        label,
      );
    });
  }
  scanLedger.throwIfFailed("esbuild scanner resolution rows failed");

  // The same request inside its own resolution goes to the next resolver, from
  // the original and from the transformed importer alike; another one does not.
  answer = found();
  asked.length = 0;
  const inner: unknown[] = [];
  nested = async () => {
    nested = undefined;
    inner.push(await toTransformed(request()));
    inner.push(await toTransformed(request({ namespace: "file" })));
    inner.push(
      await toTransformed(request({ namespace: "ttsc-dependency-scan" })),
    );
    inner.push(await toTransformed(request({ kind: "dynamic-import" })));
  };
  const outer = await toTransformed(request());
  assert.equal(outer?.namespace, "ttsc-dependency-scan");
  assert.deepEqual(inner.slice(0, 3), [undefined, undefined, undefined]);
  assert.deepEqual(inner[3], outer, "a different request resolves by itself");
  assert.equal(asked.length, 2);
  const failure = new Error("resolver failure");
  answer = failure;
  await assert.rejects(
    async () => toTransformed(request()),
    (error) => error === failure,
  );
  answer = found();
  assert.equal(
    (await toTransformed(request()))?.namespace,
    "ttsc-dependency-scan",
    "a failed request can be asked again",
  );

  // The transformed node imports its original, which Vite's loader then reads.
  assert.equal(owned.namespace, "ttsc-dependency-scan");
  assert.equal(owned.filter.test(file), true);
  const loading = (id: string): OnLoadArgs => ({
    path: id,
    namespace: "ttsc-dependency-scan",
    suffix: "",
    pluginData: found(),
    with: {},
  });
  const edge = (id: string): string =>
    `import ${JSON.stringify(`ttsc-dependency-original:${id}`)};\n`;
  assert.deepEqual(await load(loading(file)), {
    contents: `changed\n${edge(file)}`,
    loader: "ts",
    resolveDir: root,
    pluginData: "host data",
  });
  assert.deepEqual(
    await load(loading(view)),
    {
      contents: `view\n${edge(view)}`,
      loader: "tsx",
      resolveDir: root,
      pluginData: "host data",
    },
    "an unchanged source is scanned as it is written",
  );
  assert.deepEqual(transformed, [
    ["authored", file],
    ["view", view],
  ]);
  initial.loader = { ".ts": "tsx" };
  assert.equal((await load(loading(file)))?.loader, "tsx", "the host's loader");
  await assert.rejects(
    async () => load(loading(path.join(root, "gone.ts"))),
    { code: "ENOENT" },
    "a source removed meanwhile fails its own load",
  );
  assert.equal(original.namespace, "ttsc-dependency-scan");
  assert.equal(original.filter.test(`ttsc-dependency-original:${file}`), true);
  assert.equal(original.filter.test(file), false);
  assert.deepEqual(
    await toOriginal(
      request({
        path: `ttsc-dependency-original:${file}`,
        namespace: "ttsc-dependency-scan",
      }),
    ),
    { path: file, namespace: "file", pluginData: "importer data" },
  );
}

/** A dependency bundle takes the ordinary transform, and no extra node. */
async function assertEsbuildBundle(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-unplugin-bundle-");
  const write = (name: string, text: string): string => {
    const file = path.join(root, name);
    fs.writeFileSync(file, text);
    return file;
  };
  const map = { version: 3, sources: ["main.ts"], names: [], mappings: "AAAA" };
  const transformed: string[] = [];
  const { resolvers, loaders } = await esbuildHooks(
    { entryPoints: ["main.ts"], loader: { ".mts": "text", ".cts": "js" } },
    async (source) => {
      transformed.push(source);
      if (source === "unchanged") return undefined;
      return source === "mapped"
        ? { code: "changed", map: map as never }
        : { code: "changed" };
    },
  );
  assert.equal(resolvers.length, 0, "a bundle resolves as the host does");
  assert.equal(loaders.length, 1);
  const [owned, load] = loaders[0]!;
  assert.equal(owned.namespace, "file");
  const loading = (id: string) =>
    load({
      path: id,
      namespace: "file",
      suffix: "",
      pluginData: undefined,
      with: {},
    });
  assert.deepEqual(await loading(write("main.ts", "plain")), {
    contents: "changed",
    loader: "ts",
    resolveDir: root,
  });
  assert.equal((await loading(write("a.tsx", "plain")))?.loader, "tsx");
  assert.equal((await loading(write("a.cts", "plain")))?.loader, "js");
  const inline = (await loading(write("b.ts", "mapped")))?.contents as string;
  assert.deepEqual(
    JSON.parse(
      Buffer.from(
        /^changed\n\/\/# sourceMappingURL=[^,]*;base64,(.*)\n$/.exec(
          inline,
        )![1]!,
        "base64",
      ).toString("utf8"),
    ),
    map,
    "esbuild composes the map it finds in the text",
  );
  assert.equal(await loading(write("c.ts", "unchanged")), undefined);
  assert.equal(transformed.length, 5);
  assert.equal(await loading(write("a.d.ts", "declared")), undefined);
  assert.equal(await loading(write("a.mts", "text")), undefined);
  assert.equal(
    transformed.length,
    5,
    "the host's own modules reach no compile",
  );
}
