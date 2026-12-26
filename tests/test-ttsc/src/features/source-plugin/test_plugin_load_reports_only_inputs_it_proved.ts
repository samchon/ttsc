import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { HostInputMetadataSignatures } from "../../../../../packages/ttsc/src/plugin/internal/load/HostInputMetadataSignatures";
import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { readProjectHostInputSnapshot } from "../../../../../packages/ttsc/src/plugin/internal/load/readProjectHostInputSnapshot";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies a plugin load reports a host input with a proof only where nothing
 * contradicts it, and refuses a descriptor whose claims have the wrong form.
 *
 * A later launch reuses the answer of a load while the reported inputs hold. A
 * proof for a file that moved during the load, or that only the descriptor
 * claims against the loader's own reading, serves a stale answer for good.
 *
 * 1. Refuse each malformed declaration, and a linked package in the check stage.
 *    Declare inputs that agree with the loader's reading, contradict it, lack a
 *    fingerprint or did not hold still. Repeat claims under several spellings
 *    of one name and across three plugins.
 * 2. Give a plugin a config file, and let discovery read the project manifest.
 * 3. Edit the config during the load. Edit it, add a nearer manifest and move the
 *    folder behind a link between the two observations of the selection, and
 *    edit it at every one. Look packages with `exports` up while other writes
 *    move both folders above a missing candidate. Make one manifest candidate a
 *    link to nowhere.
 * 4. Break Go's settings file, and refuse the handoffs of the load.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader runs whole with a real project, record store and binary cache; the case reads only its result, its handoffs and its errors.
 * @evidence contracts/testing.md#independent-expectations The test hashes authored bytes. A spelling with a dot segment names the same input. Conflicting claims invalidate only the disputed field.
 * @evidence contracts/testing.md#distinguishing-cases Each malformed member beside its valid form, an agreeing against a contradicting claim, a file that stood still against one that moved during the load, once during the selection and at every observation of it, a map read by Node's conditions against one read by those of ttsc, a named against an unnamed manifest, and a handoff that failed against a build that failed.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project; Go and the descriptor runtime are answered here, so no process starts.
 */
export function test_plugin_load_reports_only_inputs_it_proved(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":[]}',
      "package.json": '{"name":"consumer"}',
      "config/note.txt": "",
      "held/package.json": "{}",
      "lib/go.mod": "module example.com/lib\n",
      "lib/lib.go": "package lib\n",
      "nested/tsconfig.json": '{"files":[]}',
      "one/go.mod": "module example.com/one\n",
      "one/main.go": "package main\n",
      "plugins/one.cjs": "// one\n",
      "plugins/package.json": "{}",
      "plugins/three.cjs": "// three\n",
      "plugins/two.cjs": "// two\n",
      settings: "",
    }),
  );
  const file = (name: string): string => path.join(root, ...name.split("/"));
  const junction = process.platform === "win32" ? "junction" : "dir";
  fs.mkdirSync(file("node_modules"));
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    file("node_modules/typescript"),
    junction,
  );
  const descriptor = file("plugins/one.cjs");
  const extra = file("extra.json");
  const manifest = file("package.json");
  const settings = file("settings");
  const tsconfig = file("tsconfig.json");
  const digest = (name: string): string =>
    crypto.createHash("sha256").update(fs.readFileSync(name)).digest("hex");
  const other = "0".repeat(64);

  let declared: object = {};
  let claims: (string | null)[] = [];
  const evaluator = new AuthoredDescriptorEvaluator(() => ({
    hostInputHashes: {},
    name: "one",
    source: file("one"),
    stage: "check",
    ...declared,
    ...(claims.length === 0
      ? {}
      : { hostInputHashes: { [extra]: claims.shift() } }),
  }));
  // An evaluation that prints is not recorded, so every load asks again.
  const evaluate = () => ({ stdout: "evaluated\n" });
  evaluator.reply = evaluate;
  const go = new AuthoredGoTool(file("sdk"));
  go.authorOverlay();
  const node = go.authorNode();
  go.reply = (query) => {
    if (query.binary !== go.binary) return evaluator.answer(query);
    if (query.args[0] !== "build") return undefined;
    fs.writeFileSync(
      path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
      "authored binary",
    );
    return {};
  };
  AuthoredGoTool.settle();
  const env = SidecarEnvironment.merge(process.env, {
    CGO_ENABLED: "0",
    GOENV: settings,
    GOFLAGS: undefined,
    GOTOOLCHAIN: undefined,
    TTSC_CACHE_DIR: undefined,
    TTSC_GO_BINARY: go.binary,
    TTSC_NODE_BINARY: node,
    TTSC_TSGO_BINARY: undefined,
    TTSC_TSGO_SOURCE: undefined,
  });
  type Options = Partial<Parameters<typeof loadProjectPlugins>[0]>;
  const locators = () => [
    process.env.TTSC_NODE_BINARY,
    process.env.TTSC_TTSX_BINARY,
  ];
  const load = (change: object = {}, options: Options = {}) => {
    declared = change;
    const before = locators();
    try {
      return go.run(() =>
        loadProjectPlugins({
          binary: "",
          cacheDir: file("cache"),
          cwd: root,
          entries: [{ transform: "./plugins/one.cjs" }],
          env,
          print: evaluator.print,
          tsconfig,
          ...options,
        }),
      );
    } finally {
      // A load lends its locators to the evaluators, whether or not it throws.
      assert.deepEqual(locators(), before);
    }
  };

  // 1. What a descriptor may not declare.
  const listed = { hostInputs: [extra] };
  for (const [change, message] of [
    [{ hostInputs: "x" }, /"one" has invalid "hostInputs"; expected an array/],
    [{ hostInputs: ["x"] }, /invalid "hostInputs" entry "x"/],
    [{ hostInputs: [7] }, /invalid "hostInputs" entry 7/],
    [{ hostInputHashes: [] }, /invalid "hostInputHashes"; expected an object/],
    [{ hostInputHashes: 7 }, /invalid "hostInputHashes"; expected an object/],
    [{ hostInputHashes: { x: null } }, /invalid "hostInputHashes" key "x"/],
    [
      { hostInputHashes: { [extra]: null } },
      /fingerprints ".*extra\.json" without listing it/,
    ],
    [
      { ...listed, hostInputHashes: { [extra]: "A".repeat(64) } },
      /invalid fingerprint for ".*extra\.json"/,
    ],
    [
      { ...listed, hostInputHashes: { [extra]: 7 } },
      /invalid fingerprint for ".*extra\.json"/,
    ],
    [{ hostInputRealpaths: [] }, /invalid "hostInputRealpaths"; expected an/],
    [{ hostInputRealpaths: 7 }, /invalid "hostInputRealpaths"; expected an/],
    [
      { hostInputRealpaths: { x: null } },
      /invalid "hostInputRealpaths" key "x"/,
    ],
    [
      { hostInputRealpaths: { [extra]: null } },
      /identifies ".*extra\.json" without listing it/,
    ],
    [
      { ...listed, hostInputRealpaths: { [extra]: "x" } },
      /invalid physical identity for ".*extra\.json"/,
    ],
    [
      { ...listed, hostInputRealpaths: { [extra]: 7 } },
      /invalid physical identity for ".*extra\.json"/,
    ],
    [{ source: file("lib") }, /only transform-stage plugins can be linked/],
  ] as [object, RegExp][])
    assert.throws(() => load(change), message, JSON.stringify(change));

  // A claim adds a proof only where the loader has none of its own.
  const plain = load();
  assert.equal(plain.nativePlugins.length, 1);
  assert.equal(plain.descriptorReadsDeclared, true);
  assert.equal(plain.hostInputHashes[descriptor], digest(descriptor));
  assert.equal(plain.hostInputRealpaths[descriptor], descriptor);
  assert.equal(plain.hostInputHashes[tsconfig], digest(tsconfig));
  const proofs = (change: object, input: string) => {
    const loaded = load({ hostInputs: [input], ...change });
    assert.ok(loaded.hostInputs.includes(input), "a listed input is named");
    return [loaded.hostInputHashes[input], loaded.hostInputRealpaths[input]];
  };
  const claim = (input: string, hash: string | null, target: string | null) =>
    proofs(
      {
        hostInputHashes: { [input]: hash },
        hostInputRealpaths: { [input]: target },
      },
      input,
    );
  assert.deepEqual(claim(extra, other, extra), [other, extra]);
  assert.deepEqual(claim(extra, null, null), [null, null]);
  assert.deepEqual(proofs({}, extra), [undefined, undefined]);
  assert.deepEqual(claim(descriptor, digest(descriptor), descriptor), [
    digest(descriptor),
    descriptor,
  ]);
  assert.deepEqual(claim(descriptor, other, extra), [undefined, undefined]);
  assert.deepEqual(proofs({}, descriptor), [undefined, undefined]);

  // The descriptor may use several spellings of one input (#3412).
  const hash = digest(descriptor);
  for (const input of [extra, descriptor]) {
    const dir = path.dirname(input) + path.sep;
    const dot = "." + path.sep;
    const first = dir + dot + path.basename(input);
    const middle = dir + dot + dot + path.basename(input);
    const agreed = { [first]: hash, [middle]: hash, [input]: hash };
    const targets = { [first]: middle, [middle]: first, [input]: input };
    const read = (hashes: object, paths: object) =>
      proofs(
        {
          hostInputs: [first, input],
          hostInputHashes: hashes,
          hostInputRealpaths: paths,
        },
        input,
      );
    assert.deepEqual(
      read({ ...agreed, [middle]: null }, targets),
      [undefined, input],
      "conflicting declared aliases retained a proof",
    );
    assert.deepEqual(read(agreed, { ...targets, [first]: null }), [
      hash,
      undefined,
    ]);
    assert.deepEqual(
      read({ ...agreed, [input]: other }, { ...targets, [input]: settings }),
      [undefined, undefined],
    );
    assert.deepEqual(read(agreed, targets), [hash, input]);
    assert.throws(
      () => read({ ...agreed, [first]: null, [input]: "bad" }, targets),
      /invalid fingerprint/,
    );
  }

  evaluator.reply = (evaluation) => {
    const observation = evaluation.report!.observation as { lines: string[] };
    observation.lines = observation.lines.map((line) => {
      const { resolved } = JSON.parse(line);
      return resolved === descriptor
        ? `${JSON.stringify({ resolved, unstable: true })}\n`
        : line;
    });
    evaluation.rows = observation.lines.join("");
    return evaluate();
  };
  assert.equal(
    claim(descriptor, digest(descriptor), descriptor)[0],
    undefined,
    "a claim does not revive what moved while it was read",
  );
  evaluator.reply = evaluate;

  // Three plugins read one file, and the second saw another state of it.
  for (const [hashes, proof] of [
    [[other, other, other], other],
    [[other, null, other], undefined],
  ] as const) {
    claims = [...hashes];
    const shared = load(
      { hostInputs: [extra] },
      {
        entries: ["one", "two", "three"].map((name) => ({
          transform: `./plugins/${name}.cjs`,
        })),
      },
    );
    assert.deepEqual(claims, [], "every plugin is evaluated");
    assert.equal(shared.hostInputHashes[extra], proof);
  }

  // 2. The native plugin proves a config file, unless the descriptor read it.
  const configFile = "./one.config.json";
  const configured = (
    change: object,
    entry: object,
    pluginConfigDir?: string,
  ): string[] => {
    const loaded = load(change, {
      entries: [{ transform: descriptor, ...entry }],
      pluginConfigDir,
    });
    for (const input of loaded.deferredHostInputs)
      assert.ok(loaded.hostInputs.includes(input));
    return loaded.deferredHostInputs;
  };
  const config = file("one.config.json");
  assert.deepEqual(configured({}, {}), []);
  assert.deepEqual(configured({}, { configFile: " " }), []);
  assert.deepEqual(configured({}, { configFile }), [config]);
  assert.deepEqual(configured({}, { configFile: config }), [config]);
  assert.deepEqual(configured({}, { configFile }, "config"), [
    file("config/one.config.json"),
  ]);
  assert.deepEqual(configured({ hostInputs: [config] }, { configFile }), []);

  // Discovery reads known members of the manifest; another reader reads all.
  const discovered = (change: object, entry: object = {}) => {
    fs.writeFileSync(
      file("discovery.json"),
      JSON.stringify({
        compilerOptions: {
          plugins: [{ transform: "./plugins/one.cjs", ...entry }],
        },
        files: [],
      }),
    );
    const loaded = load(change, {
      entries: undefined,
      tsconfig: file("discovery.json"),
    });
    assert.equal(loaded.nativePlugins.length, 1);
    return loaded;
  };
  const projected = (...args: Parameters<typeof discovered>) =>
    Object.keys(discovered(...args).discoveryManifestProjections);
  assert.deepEqual(projected({}), [manifest]);
  assert.deepEqual(projected({}, { configFile: "./package.json" }), []);
  assert.deepEqual(
    projected({
      hostInputs: [manifest],
      hostInputHashes: { [manifest]: digest(manifest) },
    }),
    [],
  );
  const undeclared = discovered({ hostInputHashes: undefined });
  assert.equal(undeclared.descriptorReadsDeclared, false);
  assert.deepEqual(Object.keys(undeclared.discoveryManifestProjections), []);
  assert.equal(undeclared.hostInputHashes[manifest], digest(manifest));

  // A disabled entry is no plugin.
  const evaluations = evaluator.evaluations.length;
  const disabled = load(
    {},
    { entries: [{ transform: "./plugins/one.cjs", enabled: false }] },
  );
  assert.equal(disabled.nativePlugins.length, 0);
  assert.equal(evaluator.evaluations.length, evaluations);

  // 3. A file that moved is named without a proof of either state.
  evaluator.reply = () => {
    fs.appendFileSync(tsconfig, "\n");
    return evaluate();
  };
  const moved = load();
  evaluator.reply = evaluate;
  assert.ok(moved.hostInputs.includes(tsconfig));
  assert.equal(moved.hostInputHashes[tsconfig], undefined);
  assert.equal(moved.hostInputRealpaths[tsconfig], tsconfig);

  // Nothing shows when the target of a broken link appears and leaves again.
  const nearer = file("nested/package.json");
  const nested = {
    entries: undefined,
    tsconfig: file("nested/tsconfig.json"),
  };
  const absent = load({}, nested);
  assert.equal(absent.hostInputHashes[nearer], null);
  assert.equal(absent.hostInputHashes[manifest], digest(manifest));

  // Nor does the end of a load show what moved while the project was selected.
  const select = (
    move: (observation: number) => void,
    pluginConfigDir?: string,
  ) => {
    let observations = 0;
    const selected = readProjectHostInputSnapshot(
      { file: nested.tsconfig, includePluginDiscovery: true, pluginConfigDir },
      (files) => {
        const seen = HostInputMetadataSignatures.observeAll(files);
        move(++observations);
        return seen;
      },
    );
    return { ...selected, observations };
  };
  const once =
    (move: () => void, at = 1) =>
    (observation: number) => {
      if (observation === at) move();
    };
  const edit = () => fs.appendFileSync(nested.tsconfig, "\n");
  assert.equal(select(() => undefined).observations, 2);
  const edited = select(once(edit));
  assert.equal(edited.observations, 4);
  assert.equal(
    edited.hostInputHashes[nested.tsconfig],
    digest(nested.tsconfig),
  );
  const arrived = select(once(() => fs.writeFileSync(nearer, "{}")));
  assert.equal(arrived.hostInputHashes[nearer], digest(nearer));
  assert.equal(arrived.hostInputs.includes(manifest), false);
  fs.rmSync(nearer);
  const way = file("way");
  fs.symlinkSync(file("held"), way, junction);
  // The file keeps its metadata, so only its path tells, after it was read.
  const renamed = select(
    once(() => {
      fs.renameSync(file("held"), file("elsewhere"));
      if (process.platform === "win32") fs.rmdirSync(way);
      else fs.unlinkSync(way);
      fs.symlinkSync(file("elsewhere"), way, junction);
    }, 2),
    way,
  );
  assert.equal(renamed.observations, 4);
  assert.equal(
    renamed.hostInputRealpaths[path.join(way, "package.json")],
    file("elsewhere/package.json"),
  );
  const restless = select(edit);
  assert.equal(restless.observations, 6);
  assert.equal(restless.project.path, nested.tsconfig);
  assert.ok(restless.hostInputs.includes(nested.tsconfig));
  assert.deepEqual(
    [restless.hostInputHashes, restless.hostInputRealpaths],
    [{}, {}],
  );

  // Other writes in the folders above a missing candidate cost no proof of it,
  // since the map alone gives the answer (#2885). Node reads the map by its own
  // conditions, and ttsc by its own where a package opts in.
  TestProject.writeFiles(root, {
    "node_modules/opted/index.cjs": "",
    "node_modules/opted/package.json":
      '{"exports":{"ttsc":"./plugin.cjs","require":"./index.cjs"}}',
    "node_modules/opted/plugin.cjs": "",
    "node_modules/plain/index.cjs": "",
    "node_modules/plain/other.cjs": "",
    "node_modules/plain/package.json":
      '{"exports":{"import":"./other.cjs","require":"./index.cjs"}}',
    "outer/app/tsconfig.json": '{"files":[]}',
  });
  AuthoredGoTool.settle();
  const resolver = Module as unknown as {
    _resolveFilename: (request: string, ...rest: unknown[]) => string;
  };
  const resolveFilename = resolver._resolveFilename;
  for (const name of ["opted", "plain"]) {
    let writes = 0;
    resolver._resolveFilename = function (request, ...rest) {
      if (request.startsWith(name) && writes++ === 0)
        for (const folder of ["outer", "outer/app"])
          fs.writeFileSync(file(`${folder}/beside-${name}.txt`), "");
      return resolveFilename.call(this, request, ...rest);
    };
    let found: ReturnType<typeof load>;
    try {
      found = load(
        {},
        {
          entries: [{ transform: name }],
          tsconfig: file("outer/app/tsconfig.json"),
        },
      );
    } finally {
      resolver._resolveFilename = resolveFilename;
    }
    assert.ok(writes > 0, `${name}: the folders moved during the lookup`);
    for (const missing of ["outer/app", "outer"].map((folder) =>
      file(`${folder}/node_modules/${name}`),
    )) {
      assert.ok(found.hostInputs.includes(missing), missing);
      assert.equal(found.hostInputHashes[missing], null, missing);
    }
  }

  fs.symlinkSync(file("nowhere"), nearer, junction);
  const broken = load({}, nested);
  assert.deepEqual(
    [nearer, manifest, nested.tsconfig].filter(
      (input) => !broken.hostInputs.includes(input),
    ),
    [],
  );
  assert.deepEqual(
    [
      broken.hostInputHashes,
      broken.hostInputRealpaths,
      broken.discoveryManifestProjections,
    ].map((proof) => Object.keys(proof).length),
    [0, 0, 0],
  );

  // 4. A load that Go's settings broke names them, so their repair is heard.
  type Handoff = Parameters<NonNullable<Options["onWatchInputs"]>>;
  const watching = (publish: (handoff: Handoff, count: number) => void) => {
    const handoffs: Handoff[] = [];
    let error: unknown;
    try {
      load(
        {},
        {
          onWatchInputs: (...handoff: Handoff) => {
            publish(handoff, handoffs.push(handoff));
          },
        },
      );
    } catch (failure) {
      error = failure;
    }
    return { error, handoffs };
  };
  const refuse = (): never => {
    throw new Error("no watch");
  };
  const lost = watching((_, count) => {
    if (count === 2) refuse();
  });
  assert.equal((lost.error as Error).message, "no watch");
  assert.equal(lost.handoffs.length, 2, "a failed owner is not asked again");

  fs.writeFileSync(settings, "GOTOOLCHAIN=invalid-toolchain\n");
  AuthoredGoTool.settle();
  const failed = watching(() => undefined);
  assert.match((failed.error as Error).message, /invalid GOTOOLCHAIN/);
  const recovery = failed.handoffs.at(-1)!;
  assert.deepEqual(recovery[0], failed.handoffs.at(-2)![0]);
  assert.ok(
    Object.values(recovery[2] ?? {}).some(({ entries }) =>
      entries.some(
        ([key]) => PluginBuildEnvironmentWitness.pathOf(key)?.file === settings,
      ),
    ),
    "the settings file is watched",
  );
  const silent = watching(([, , workspace]) => {
    if (workspace !== undefined) refuse();
  });
  assert.ok(silent.error instanceof AggregateError);
  assert.match(silent.error.message, /invalid GOTOOLCHAIN/);
  assert.match(
    silent.error.message,
    /could not publish Go workspace recovery inputs: no watch/,
  );
  assert.equal(silent.error.errors.length, 2);
  fs.writeFileSync(settings, "");
  AuthoredGoTool.settle();
  assert.equal(watching(() => undefined).error, undefined);
}
