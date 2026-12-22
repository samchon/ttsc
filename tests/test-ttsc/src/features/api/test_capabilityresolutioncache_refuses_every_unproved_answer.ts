import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ITtscCapabilityResolutionEntry } from "../../../../../packages/ttsc/src/plugin/internal/ITtscCapabilityResolutionEntry";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { realpathHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/realpathHostInputPaths";
import { readCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/readCapabilityResolution";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { pluginSourceState } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceState";
import { writeCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/writeCapabilityResolution";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a recorded capability answer is believed only while everything it
 * was computed from still holds.
 *
 * A stale answer looks like a correct one: the old binary still exists after
 * its source, build environment or project changed (samchon/ttsc#1492). Every
 * refusal starts from a freshly recorded answer that hits, so it proves its own
 * change. The record store of production proves the Node runtime, which every
 * lookup streamed whole without it (#1725). A variable that names one `ttsx`
 * run must not hide the answer, or every run resolves again (#2296).
 *
 * 1. Record an answer over host inputs; require its declarations back, also under
 *    a per-run variable, and none under any other variable.
 * 2. Change each host input, the binary and the entry; require a refusal.
 * 3. Record an answer over a Go module; move its bytes, metadata, recorded digest,
 *    recorded state and build environment apart.
 * 4. Require the writer to refuse inputs without a proof, and to record no digest
 *    under an environment the state was not taken in.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual writer and reader run over real files, an authored Go module and real entry files; their returned entry or null, the stored signature that selects the metadata lane, and the questions put to the environment reader are asserted.
 * @evidence contracts/testing.md#independent-expectations Each row changes one authored input. The corrupted digest and the all-zero state differ from the observed ones by assertion, so a hit or a miss shows which reading the reader trusted, not what it computed. The environment readings are literals.
 * @evidence contracts/testing.md#distinguishing-cases Content, absence, appearance and physical path of inputs; binary; syntax, shape, format and product version of entries. Unchanged metadata trusts the wrong digest and refuses, moved metadata reads the same bytes and accepts, edited bytes refuse and restored ones hit again. A pruned file keeps the answer. An environment that moved or cannot be read refuses it; one whose kept reading was only behind does not.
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
  const key = {
    cwd,
    env: { TTSC_CACHE_DIR: cache },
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
    change: (entry: ITtscCapabilityResolutionEntry) => object,
  ): void => {
    const file = entryFile();
    const entry = JSON.parse(
      fs.readFileSync(file, "utf8"),
    ) as ITtscCapabilityResolutionEntry;
    fs.writeFileSync(file, JSON.stringify(change(entry)));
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
  const malformed: Record<
    string,
    (entry: ITtscCapabilityResolutionEntry) => object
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
  };
  for (const [name, change] of [
    [
      "a changed config",
      () => fs.writeFileSync(tsconfig, '{"compilerOptions":{"strict":true}}'),
    ],
    [
      "a changed manifest",
      () => fs.writeFileSync(manifest, '{"name":"fixture","ttsc":{}}'),
    ],
    ["a deleted manifest", () => fs.rmSync(manifest)],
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
  const settle = (): void => {
    const past = new Date(Date.now() - 3_600_000);
    for (const name of ["go.mod", "main.go"])
      fs.utimesSync(path.join(module, name), past, past);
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
  if (failures.length !== 0)
    throw new AggregateError(failures, "Capability answers were misjudged");
}
