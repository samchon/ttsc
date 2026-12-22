import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { resolveCapabilityPluginResolution } from "../../../../../packages/ttsc/src/plugin/resolveCapabilityPlugins";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies the answer about a project's plugins is complete, and is kept for a
 * later process only when every part of the load proved what it read.
 *
 * A sidecar finds its own configuration in the manifest it is handed, so a
 * manifest of the asked plugins alone leaves it without one. An answer kept
 * without a proof is served after the unproved part has changed.
 *
 * 1. Ask two configured plugins for the capability of either, of both and of
 *    none.
 * 2. Edit the file only a native plugin reads, then a source of the plugin.
 * 3. Withdraw one proof at a time; each load stands but leaves no record.
 *
 * @evidence contracts/testing.md#behavioral-verification The production resolver, loader, source build and record store work on a real project; the result's own freshness query is asked after each edit.
 * @evidence contracts/testing.md#independent-expectations What each descriptor declares is authored here, and the number of loads follows from what moved between two resolutions.
 * @evidence contracts/testing.md#distinguishing-cases A flag that is true against one that is only truthy, a plugin that asks for the project context against one that does not, a deferred against a proved input, and one row for each proof beside a load that has all of them.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project and cache; Go and the descriptor runtime are answered here, so no process starts. Projects without plugins belong to `test_capability_resolution_is_served_only_while_its_runtime_and_inputs_hold`.
 */
export function test_capability_resolution_keeps_only_an_answer_its_plugins_proved(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-capability-plugins-"),
  );
  const file = (name: string): string => path.join(root, ...name.split("/"));
  const config = (change: object = {}): string =>
    JSON.stringify({
      compilerOptions: {
        plugins: [
          { transform: "./one.cjs", configFile: "./one.config.json" },
          { transform: "./two.cjs" },
        ],
      },
      files: [],
      ...change,
    });
  TestProject.writeFiles(root, {
    "one.cjs": "// one\n",
    "one.config.json": "{}",
    "package.json": '{"name":"app","imports":{"#preset":"./preset.json"}}',
    "plugin/go.mod": "module example.com/plugin\n",
    "plugin/main.go": "package main\n",
    "preset.json": "{}",
    "tools/node": "authored node",
    "tsconfig.json": config(),
    "two.cjs": "// two\n",
    settings: "",
  });
  fs.mkdirSync(file("node_modules"));
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    file("node_modules/typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const node = file("tools/node");

  const capabilities: Record<string, object> = {
    "one.cjs": { both: true, lsp: true, projectContextArgs: true },
    "two.cjs": { both: true, graph: true, lsp: "yes" },
  };
  let declared: object = {};
  const evaluator = new AuthoredDescriptorEvaluator((request) => {
    const name = path.basename(request);
    return {
      capabilities: capabilities[name],
      hostInputHashes: {},
      name: path.parse(name).name,
      source: file("plugin"),
      stage: "check",
      ...declared,
    };
  });
  const go = new AuthoredGoTool(file("sdk"));
  go.authorOverlay();
  const other = file("other");
  AuthoredGoTool.install(other);
  let delegated = false;
  go.reply = (query) => {
    if (query.args[0] === "-e")
      return AuthoredDescriptorEvaluator.runtime(query.binary);
    if (query.binary !== go.binary) return evaluator.answer(query);
    if (query.args[0] === "build") {
      fs.writeFileSync(
        path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
        "authored binary",
      );
      return {};
    }
    // Go may choose another toolchain for the generated workspace.
    return delegated &&
      query.args.includes("GOROOT") &&
      SidecarEnvironment.read(query.env, "GOTOOLCHAIN") !== "local" &&
      fs.existsSync(path.join(query.cwd, "go.work"))
      ? {
          stdout: JSON.stringify({
            ...JSON.parse(go.answer(query).stdout as string),
            GOROOT: other,
            GOVERSION: "go1.28.0",
          }),
        }
      : undefined;
  };
  AuthoredGoTool.settle();
  const env = SidecarEnvironment.merge(process.env, {
    CGO_ENABLED: "0",
    GOENV: file("settings"),
    GOFLAGS: undefined,
    GOROOT: undefined,
    GOTOOLCHAIN: undefined,
    NODE_OPTIONS: undefined,
    TTSC_CACHE_DIR: file("cache"),
    TTSC_GO_BINARY: go.binary,
    TTSC_GO_CACHE_DIR: file("go-cache"),
    TTSC_NODE_BINARY: node,
    TTSC_TSGO_BINARY: undefined,
    TTSC_TSGO_SOURCE: undefined,
  });
  const resolve = (capability: string = "lsp") => {
    let loads = 0;
    const result = go.run(() =>
      resolveCapabilityPluginResolution(
        { capability, cwd: root, tsconfig: "tsconfig.json" },
        {
          binary: () => {
            ++loads;
            return "helper";
          },
          env,
        },
      ),
    );
    assert.equal(result.status, "resolved");
    return { current: () => go.run(() => result.isCurrent()), loads, result };
  };

  // 1. Each asks for its own flag and is told of all.
  const first = resolve();
  assert.equal(first.loads, 1);
  assert.equal(first.current(), true);
  const [one, ...more] = first.result.plugins;
  assert.equal(more.length, 0, "a flag has to be true, not truthy");
  assert.equal(fs.readFileSync(one!.binary, "utf8"), "authored binary");
  assert.deepEqual(
    (JSON.parse(one!.manifest) as { name: string; stage: string }[]).map(
      ({ name, stage }) => [name, stage],
    ),
    [
      ["one", "check"],
      ["two", "check"],
    ],
  );
  assert.equal(
    (JSON.parse(one!.projectContext!) as { physicalProjectRoot: string })
      .physicalProjectRoot,
    root,
  );
  const second = resolve("graph");
  assert.equal(second.loads, 0, "one answer serves every capability");
  assert.deepEqual(
    second.result.plugins.map((plugin) => [
      plugin.manifest,
      "projectContext" in plugin,
    ]),
    [[one!.manifest, false]],
  );
  assert.deepEqual(
    resolve("both").result.plugins,
    [one, second.result.plugins[0]],
    "in configured order, each with the context it asked for",
  );
  assert.deepEqual(resolve("absent").result.plugins, []);

  // 2. What the native plugin alone reads is its own to prove.
  fs.writeFileSync(file("one.config.json"), '{"edited":true}');
  assert.equal(first.current(), true);
  assert.equal(resolve().loads, 0);
  fs.writeFileSync(file("plugin/main.go"), "package main\n// edited\n");
  assert.equal(first.current(), false);
  assert.deepEqual([resolve().loads, resolve().loads], [1, 0]);

  // 3. Each row takes one proof away and gives it back.
  const nothing = () => undefined;
  const failures: Error[] = [];
  for (const [index, [name, withdraw, restore]] of (
    [
      ["all proofs", nothing, nothing],
      [
        "undeclared reads",
        () => (declared = { hostInputHashes: undefined }),
        () => (declared = {}),
      ],
      [
        "an incomplete observation",
        () =>
          (evaluator.reply = (evaluation) => {
            (evaluation.report!.observation as { complete: boolean }).complete =
              false;
            return undefined;
          }),
        () => (evaluator.reply = nothing),
      ],
      [
        "an inherited config Node's resolver chose",
        () =>
          fs.writeFileSync(
            file("tsconfig.json"),
            config({ extends: "#preset" }),
          ),
        () => fs.writeFileSync(file("tsconfig.json"), config()),
      ],
      [
        "a runtime replaced during the load",
        () =>
          (evaluator.reply = () => {
            fs.appendFileSync(node, " replaced");
            return undefined;
          }),
        () => (evaluator.reply = nothing),
      ],
      [
        "a toolchain of the generated workspace",
        () => (delegated = true),
        () => (delegated = false),
      ],
    ] as [string, () => unknown, () => unknown][]
  ).entries()) {
    // Other descriptor and source bytes leave no earlier record to answer.
    const renew = (pass: number): void => {
      fs.writeFileSync(file("one.cjs"), `// one ${index} ${pass}\n`);
      fs.writeFileSync(
        file("plugin/main.go"),
        `package main\n// ${index} ${pass}\n`,
      );
      AuthoredGoTool.settle();
    };
    const kept = index === 0;
    try {
      try {
        renew(1);
        withdraw();
        const loaded = resolve();
        assert.deepEqual(
          {
            loads: loaded.loads,
            plugins: loaded.result.plugins.length,
            current: loaded.current(),
            again: resolve().loads,
          },
          { loads: 1, plugins: 1, current: kept, again: kept ? 0 : 1 },
        );
      } finally {
        restore();
      }
      renew(2);
      assert.deepEqual([resolve().loads, resolve().loads], [1, 0], "restored");
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(failures, "Withdrawn proofs");
}
