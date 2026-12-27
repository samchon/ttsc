import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { ITtscCapabilityResolutionEntry } from "../../../../../packages/ttsc/src/plugin/internal/ITtscCapabilityResolutionEntry";
import { PluginCacheRecord } from "../../../../../packages/ttsc/src/plugin/internal/PluginCacheRecord";
import { DiscoveryManifestProjection } from "../../../../../packages/ttsc/src/plugin/internal/load/DiscoveryManifestProjection";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { realpathHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/realpathHostInputPaths";
import { readCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/readCapabilityResolution";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { pluginSourceFilesSignature } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceFilesSignature";
import { pluginSourceState } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceState";
import { writeCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/writeCapabilityResolution";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a recorded capability answer is believed only while everything it
 * was computed from still holds.
 *
 * A stale answer looks like a correct one: the old binary still exists after
 * its source, build environment or project changed (samchon/ttsc#1492). Every
 * refusal starts from a freshly recorded answer that hits, so it proves its own
 * change. The key names the Node runtime by its bytes, so a small file stands
 * for that runtime here. A variable that names one `ttsx` run must not hide the
 * answer, or every run resolves again (#2296).
 *
 * 1. Record an answer over host inputs; require its declarations back, also under
 *    a per-run variable, and none under any other variable or Node runtime.
 * 2. Corrupt either map, substitute a directory for a binary or omit a digest that
 *    the current observer also withholds. Require a miss in each case.
 * 3. Record an answer over a Go module; move its bytes, metadata, recorded digest,
 *    recorded state and build environment apart.
 * 4. Require the writer to refuse inputs without a proof or under a moved
 *    authority, and to record no digest under an environment the state was not
 *    taken in or for a source edited behind its reading.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual writer and reader run over real files, an authored Go module and real entry files; their returned entry or null, the stored signature that selects the metadata lane, and the questions put to the environment reader are asserted.
 * @evidence contracts/testing.md#independent-expectations Each row changes one authored input. The corrupted digest and the all-zero state differ from the observed ones by assertion, so a hit or a miss shows which reading the reader trusted, not what it computed. The environment readings are literals.
 * @evidence contracts/testing.md#distinguishing-cases Missing hashes cannot match withheld marker bytes. Invalid targets, incomplete or duplicate inputs, malformed capability flags and directory binaries refuse reuse. The adjacent projection test covers changes to unused manifest members. Changed source metadata forces a content check. A pruned file keeps the answer. A missing or changed environment refuses it.
 * @evidence contracts/testing.md#execution-ownership A unit over private files that starts no process: the build environment is supplied. Which files belong to a source is owned by test_plugin_source_state_follows_sources_and_build_environment.
 */
export function test_capabilityresolutioncache_refuses_every_unproved_answer(): void {
  const cwd = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-capability-answer-"),
  );
  const cache = path.join(cwd, "cache");
  const tsconfig = path.join(cwd, "tsconfig.json");
  const manifest = path.join(cwd, "package.json");
  const absent = path.join(cwd, "ttsc.config.json");
  const preset = path.join(cwd, "preset", "tsconfig.json");
  const binary = path.join(cwd, "plugin.exe");
  const module = path.join(cwd, "plugin");
  const main = path.join(module, "main.go");
  const files = {
    "tsconfig.json": '{"compilerOptions":{}}',
    "package.json": '{"name":"fixture"}',
    "preset/tsconfig.json": "{}",
    "plugin.exe": "binary",
    "plugin/go.mod": "module example.com/capability\n\ngo 1.26\n",
    "plugin/main.go": "package main\n\nfunc main() {}\n",
    "plugin/node_modules/pkg/index.js": "// pruned\n",
  };
  TestProject.writeFiles(cwd, files);
  const identities = PluginContentIdentities.open({
    projectRoot: cwd,
    cacheDir: TestProject.sharedPluginCache(),
    env: process.env,
  });
  assert.ok(identities);
  // The bytes and stamps of the Node runtime are part of the key.
  const runtime = path.join(cwd, "authored-node");
  const authorRuntime = (bytes: string): void => {
    fs.writeFileSync(runtime, bytes);
    fs.utimesSync(runtime, 1_700_000_000, 1_700_000_000);
  };
  authorRuntime("node");
  const key = {
    cwd,
    env: { TTSC_CACHE_DIR: cache, TTSC_NODE_BINARY: runtime },
    identities,
    readEnvironment: () => "recorded",
    tsconfig: "tsconfig.json",
    version: "1.2.3",
  };
  const hostInputs = [tsconfig, manifest, absent, preset];
  const write = (
    pluginSources: Record<string, string>,
    proof: Partial<Parameters<typeof writeCapabilityResolution>[1]> = {},
    options: Partial<Parameters<typeof writeCapabilityResolution>[0]> = {},
  ) =>
    writeCapabilityResolution(
      { ...key, ...options },
      {
        hostInputHashes: hashHostInputPaths(hostInputs),
        hostInputRealpaths: realpathHostInputPaths(hostInputs),
        hostInputs,
        manifest: '[{"name":"@ttsc/lint","stage":"check"}]',
        pluginSources,
        plugins: [{ binary, capabilities: { graphNodes: true } }],
        projectContext: '{"physicalProjectRoot":"/fixture"}',
        ...proof,
      },
    );
  const read = () => readCapabilityResolution(key);
  /** The one entry file, whatever its key hashes to. */
  const entryFile = (): string => {
    const directory = path.join(cache, "capabilities");
    const entries = fs
      .readdirSync(directory)
      .filter((name) => name.endsWith(".json"));
    assert.equal(entries.length, 1, "one project, one entry");
    return path.join(directory, entries[0]!);
  };
  const rewrite = (
    change: (entry: ITtscCapabilityResolutionEntry) => object | null,
  ): void => {
    const file = entryFile();
    // Keep the checksum valid to exercise the proof inside the record.
    const body = PluginCacheRecord.read(file) as ITtscCapabilityResolutionEntry;
    const changed = change(body);
    fs.writeFileSync(
      file,
      changed === null ? "null" : PluginCacheRecord.encode(file, changed),
    );
  };
  const failures: Error[] = [];
  const check = (name: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };

  check("an unchanged project answers from its entry", () => {
    write({});
    const hit = read();
    assert.deepEqual(hit?.plugins, [
      { binary, capabilities: { graphNodes: true } },
    ]);
    assert.equal(hit?.manifest, '[{"name":"@ttsc/lint","stage":"check"}]');
    assert.equal(hit?.projectContext, '{"physicalProjectRoot":"/fixture"}');
    assert.equal(
      readCapabilityResolution({ ...key, version: "1.2.4" }),
      null,
      "another ttsc build can discover other plugins",
    );
    assert.notEqual(read(), null);
  });
  check("only ttsc's per-run variables share an answer", () => {
    write({});
    for (const [name, shared] of [
      ["TTSX_RUNTIME_MANIFEST", true],
      ["TTSC_EXPLAIN_CACHE", true],
      ["TTSC_E2E_TRACE", true],
      ["TTSC_PROBE", false],
      ["PROBE", false],
    ] as const)
      assert.equal(
        readCapabilityResolution({
          ...key,
          env: { ...key.env, [name]: "1" },
        }) !== null,
        shared,
        name,
      );
  });
  check("an answer belongs to the bytes of its Node runtime", () => {
    write({});
    authorRuntime("edon");
    assert.equal(read(), null, "another runtime of the same size and time");
    fs.renameSync(runtime, `${runtime}.moved`);
    assert.equal(read(), null, "no runtime");
    fs.renameSync(`${runtime}.moved`, runtime);
    authorRuntime("node");
    assert.notEqual(read(), null, "the recorded runtime again");
  });
  const malformed: Record<
    string,
    (entry: ITtscCapabilityResolutionEntry) => object | null
  > = {
    "an entry without inputs": (entry) => ({
      ...entry,
      hostInputHashes: {},
      hostInputRealpaths: {},
      hostInputs: [],
    }),
    "an entry of an earlier format": (entry) => ({
      ...entry,
      version: `ttsc-capability-resolution-v7:${key.version}`,
    }),
    "an entry without its manifest": (entry) => ({
      ...entry,
      manifest: undefined,
    }),
    "an entry without capabilities": (entry) => ({
      ...entry,
      plugins: [{ binary }],
    }),
    "a source digest without its signature": (entry) => ({
      ...entry,
      pluginSources: { [module]: { digest: "0".repeat(64), state: "" } },
    }),
    "an entry that is null": () => null,
    "inputs that are no list": (entry) => ({ ...entry, hostInputs: {} }),
    "an input that is no path": (entry) => ({
      ...entry,
      hostInputs: [...entry.hostInputs, 7],
    }),
    "a repeated input": (entry) => ({
      ...entry,
      hostInputs: [...entry.hostInputs, manifest],
    }),
    "a numeric realpath reached the observer": (entry) => ({
      ...entry,
      hostInputRealpaths: { ...entry.hostInputRealpaths, [manifest]: 42 },
    }),
    "a projection without a valid file digest": (entry) => ({
      ...entry,
      hostInputHashes: { ...entry.hostInputHashes, [manifest]: "bad" },
      discoveryManifestProjections: {
        [manifest]: DiscoveryManifestProjection.of(fs.readFileSync(manifest)),
      },
    }),
    "an entry without hashes": (entry) => ({
      ...entry,
      hostInputHashes: undefined,
    }),
    "an entry without physical paths": (entry) => ({
      ...entry,
      hostInputRealpaths: undefined,
    }),
    "an input without its hash": (entry) => ({
      ...entry,
      hostInputHashes: { ...entry.hostInputHashes, [manifest]: undefined },
    }),
    "an input without its physical path": (entry) => ({
      ...entry,
      hostInputRealpaths: {
        ...entry.hostInputRealpaths,
        [manifest]: undefined,
      },
    }),
    "a projection that is no text": (entry) => ({
      ...entry,
      discoveryManifestProjections: { [manifest]: 7 },
    }),
    "projections that are a list": (entry) => ({
      ...entry,
      discoveryManifestProjections: ["x"],
    }),
    "a project context that is no text": (entry) => ({
      ...entry,
      projectContext: 7,
    }),
    "plugins that are no list": (entry) => ({ ...entry, plugins: {} }),
    "a plugin that is null": (entry) => ({ ...entry, plugins: [null] }),
    "a binary that is no path": (entry) => ({
      ...entry,
      plugins: [{ binary: 7, capabilities: {} }],
    }),
    // `CapabilityPluginResult.select` hands every recorded binary out.
    "a binary whose path is empty": (entry) => ({
      ...entry,
      plugins: [...entry.plugins, { binary: "", capabilities: {} }],
    }),
    "a directory passed as a binary": (entry) => ({
      ...entry,
      plugins: [{ binary: cwd, capabilities: { graphNodes: true } }],
    }),
    "a relative binary": (entry) => {
      const relative = path.relative(process.cwd(), binary);
      const file = path.isAbsolute(relative)
        ? path.relative(process.cwd(), fileURLToPath(import.meta.url))
        : relative;
      return { ...entry, plugins: [{ binary: file, capabilities: {} }] };
    },
    "a nonboolean capability": (entry) => ({
      ...entry,
      plugins: [{ binary, capabilities: { graphNodes: "true" } }],
    }),
    "capabilities that are a list": (entry) => ({
      ...entry,
      plugins: [{ binary, capabilities: [] }],
    }),
  };
  for (const [name, change] of [
    [
      "a changed config",
      () => fs.writeFileSync(tsconfig, '{"compilerOptions":{"strict":true}}'),
    ],
    [
      "a config no manifest parser reads",
      () => fs.writeFileSync(tsconfig, '{/* note */"compilerOptions":{}}'),
    ],
    [
      "a changed manifest",
      () => fs.writeFileSync(manifest, '{"name":"fixture","ttsc":{}}'),
    ],
    ["a deleted manifest", () => fs.rmSync(manifest)],
    [
      "missing hash matched marker bytes",
      () => {
        rewrite((entry) => ({
          ...entry,
          hostInputHashes: { ...entry.hostInputHashes, [manifest]: undefined },
        }));
        fs.writeFileSync(manifest, "ttsc:host-input:directory\0");
      },
    ],
    ["a missing input that appeared", () => fs.writeFileSync(absent, "{}")],
    [
      "equal bytes at another physical path",
      () => {
        const directory = path.dirname(preset);
        fs.renameSync(directory, path.join(cwd, "moved"));
        fs.symlinkSync(path.join(cwd, "moved"), directory, "junction");
      },
    ],
    ["a deleted binary", () => fs.rmSync(binary)],
    ["an unparsable entry", () => fs.writeFileSync(entryFile(), "{not json")],
    ...Object.entries(malformed).map(
      ([name, change]) => [name, () => rewrite(change)] as const,
    ),
  ] as const)
    check(name, () => {
      fs.rmSync(absent, { force: true });
      TestProject.writeFiles(cwd, files);
      write({});
      assert.notEqual(read(), null, "the entry holds before the change");
      change();
      assert.equal(read(), null, "the entry is refused after it");
    });
  check("inputs without a proof are not recorded", () => {
    for (const proof of [
      { hostInputs: [] },
      { hostInputHashes: {} },
      { hostInputRealpaths: {} },
    ])
      assert.equal(write({}, proof), null, Object.keys(proof)[0]);
  });

  TestProject.writeFiles(cwd, files);
  check("a projection stands only beside the hash of a file", () => {
    const projection = DiscoveryManifestProjection.of(
      fs.readFileSync(manifest),
    )!;
    const projections = (value: Record<string, string>) =>
      write({}, { discoveryManifestProjections: value })
        ?.discoveryManifestProjections;
    assert.equal(projections({ [absent]: projection }), undefined);
    assert.deepEqual(
      projections({ [absent]: projection, [manifest]: projection }),
      { [manifest]: projection },
    );
  });
  check("an answer belongs to one directory, config and authority", () => {
    write({});
    assert.notEqual(read(), null);
    for (const other of [
      { cwd: path.join(cwd, "preset") },
      { tsconfig: "preset/tsconfig.json" },
    ])
      assert.equal(
        readCapabilityResolution({ ...key, ...other }),
        null,
        Object.keys(other)[0],
      );
    const file = entryFile();
    assert.equal(write({}, {}, { expectedAuthority: `${file}.old` }), null);
    assert.notEqual(write({}, {}, { expectedAuthority: file }), null);
  });

  const settle = (): void => {
    const past = new Date(Date.now() - 3_600_000);
    for (const name of ["go.mod", "main.go"])
      fs.utimesSync(path.join(module, name), past, past);
    nextFilesystemTick();
  };
  const wrong = "0".repeat(64);
  /** Record the module as it is now and require the stored metadata lane. */
  const recordSource = (): void => {
    settle();
    const state = pluginSourceState(module, { environment: "recorded" });
    const source = write({ [module]: state })?.pluginSources[module];
    assert.equal(typeof source?.signature, "string");
    assert.notEqual(source?.digest, wrong);
    assert.notEqual(read(), null, "the entry holds before the change");
  };
  const misrecord = (): void =>
    rewrite((entry) => ({
      ...entry,
      pluginSources: {
        [module]: { ...entry.pluginSources[module], digest: wrong },
      },
    }));
  check("an edited source refuses its answer until it is restored", () => {
    recordSource();
    fs.writeFileSync(main, "package main\n\nfunc main() { println(1) }\n");
    assert.equal(fs.existsSync(binary), true);
    assert.equal(read(), null);
    fs.writeFileSync(main, files["plugin/main.go"]);
    assert.notEqual(read(), null);
    misrecord();
    assert.notEqual(read(), null, "moved metadata reads the bytes again");
  });
  check("unchanged metadata trusts the recorded digest", () => {
    recordSource();
    misrecord();
    assert.equal(read(), null);
  });
  check("a stamp a later write could share proves no digest", () => {
    recordSource();
    const later = new Date(Date.now() + 3_600_000);
    fs.utimesSync(main, later, later);
    const now = pluginSourceFilesSignature(
      module,
      PluginContentIdentities.sourceEvidence(
        PluginContentIdentities.mintReference(path.dirname(entryFile())),
      ),
    )!;
    assert.equal(now.separable, false);
    rewrite((entry) => ({
      ...entry,
      pluginSources: {
        [module]: {
          ...entry.pluginSources[module],
          digest: wrong,
          signature: now.signature,
        },
      },
    }));
    assert.notEqual(read(), null, "the bytes are read again");
    const state = pluginSourceState(module, { environment: "recorded" });
    assert.deepEqual(
      write({ [module]: state })?.pluginSources,
      { [module]: { state } },
      "nor does the writer record one",
    );
  });
  check("a state that never held is refused", () => {
    assert.notEqual(
      pluginSourceState(module, { environment: "recorded" }),
      wrong,
    );
    write({ [module]: wrong });
    assert.equal(read(), null);
  });
  check("a pruned file keeps the answer", () => {
    recordSource();
    fs.writeFileSync(
      path.join(module, "node_modules", "pkg", "index.js"),
      "// moved\n",
    );
    assert.notEqual(read(), null);
  });
  for (const [name, answers, expected] of [
    ["the recorded environment", ["recorded"], [false]],
    ["another environment", ["moved", "moved"], [false, true]],
    ["a kept reading that is behind", ["moved", "recorded"], [false, true]],
    ["a reading that fails", [null], [false]],
    ["a second reading that fails", ["moved", null], [false, true]],
  ] as const)
    check(`${name} decides the answer`, () => {
      recordSource();
      const asked: boolean[] = [];
      const answer = readCapabilityResolution({
        ...key,
        readEnvironment: (directory, refresh, projectRoot) => {
          assert.equal(directory, module);
          assert.equal(projectRoot, cwd);
          const reading = answers[asked.push(refresh === true) - 1];
          if (typeof reading !== "string") throw new Error("go env failed");
          return reading;
        },
      });
      assert.equal(answer !== null, answers.at(-1) === "recorded");
      assert.deepEqual(asked, expected);
    });
  check("a writer records no digest its environment cannot confirm", () => {
    settle();
    const state = pluginSourceState(module, { environment: "recorded" });
    for (const readEnvironment of [
      () => "moved",
      () => {
        throw new Error("go env failed");
      },
    ])
      assert.deepEqual(
        write({ [module]: state }, {}, { readEnvironment })?.pluginSources,
        { [module]: { state } },
      );
    assert.notEqual(read(), null, "the state alone is proved in full");
  });
  check("a source edited behind its digest leaves no digest", () => {
    settle();
    const state = pluginSourceState(module, { environment: "recorded" });
    /** Record the module, and edit it at one question of the record store. */
    const racing = (last?: number) => {
      let asked = 0;
      class References extends Map<bigint, bigint> {
        public override get(device: bigint): bigint | undefined {
          if (++asked === last) {
            fs.writeFileSync(
              main,
              "package main\n\nfunc main() { println(2) }\n",
            );
            settle();
          }
          return super.get(device);
        }
      }
      const source = write(
        { [module]: state },
        {},
        {
          identities: {
            ...identities,
            references: new References(identities.references),
          },
        },
      )?.pluginSources[module];
      return { asked, source };
    };
    racing();
    racing();
    const quiet = racing();
    assert.equal(typeof quiet.source?.digest, "string");
    assert.deepEqual(racing(quiet.asked).source, { state });
    assert.equal(read(), null, "the edited source is not the recorded one");
    TestProject.writeFiles(cwd, files);
  });
  if (failures.length !== 0) {
    const names = failures.map((error) => error.message).join(", ");
    throw new AggregateError(
      failures,
      `Capability answers were misjudged: ${names}`,
    );
  }
}
