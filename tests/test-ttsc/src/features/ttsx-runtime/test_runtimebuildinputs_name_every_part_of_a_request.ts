import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import { PluginBuildEnvironmentReadings } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentReadings";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { pluginSourceState } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceState";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies that the name of a stored runtime build changes with each part of
 * the request that made it, and returns when the part does.
 *
 * A part missing from the name lets ttsx run the output of another compiler,
 * another plugin or other options, and no later proof looks at it again
 * (samchon/ttsc#3661).
 *
 * 1. Name one request twice, then once for each part that a caller can change.
 * 2. Replace the bytes of the compiler, the host and Node, each with as many
 *    others, and put those of the host back.
 * 3. Rewrite a response file between two requests, then restore it.
 * 4. Report the state of a plugin source. Rewrite and restore the source, then
 *    replace the Go tool, and require a name only while the state holds.
 *
 * @evidence contracts/testing.md#behavioral-verification The production factory names real requests over a real project; two names are compared, never their form.
 * @evidence contracts/testing.md#independent-expectations Each part is changed alone by a literal beside it, and all names must differ from the first one and from each other.
 * @evidence contracts/testing.md#distinguishing-cases The unchanged request and the restored host and response file keep their name, so a name that always changes fails too. An edited plugin source has no name under its former state and another one under its present state.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; the compiler, the host, Node and Go are small authored files, and a command to the compiler fails the case.
 */
export function test_runtimebuildinputs_name_every_part_of_a_request(): void {
  const config = '{"compilerOptions":{},"include":["src"]}';
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": config,
      "tsconfig.other.json": config,
      "src/main.ts": "export const value = 1;\n",
      "arguments.txt": "--strict true\n",
    }),
  );
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const compiler = new AuthoredCompiler(root);
  const [node, native] = ["authored-node", "authored-host"].map((name) => {
    fs.writeFileSync(at(name), name, { mode: 0o755 });
    return at(name);
  }) as [string, string];
  type Execution = ReturnType<typeof BuildExecution.resolveExecutionContext>;
  const resolve = (options: RunBuildOptions = {}): Execution =>
    compiler.run(() =>
      BuildExecution.resolveExecutionContext({
        cwd: root,
        env: { TTSC_TSGO_BINARY: undefined },
        plugins: false,
        ...options,
      }),
    );
  const host = (
    changes: Record<string, unknown> = {},
  ): ITtscLoadedNativePlugin =>
    ({
      binary: native,
      capabilities: { emitObservations: true, environmentInputs: true },
      config: { level: 1 },
      kind: "executable",
      name: "host",
      source: root,
      stage: "transform",
      ...changes,
    }) as unknown as ITtscLoadedNativePlugin;
  const env = { TTSC_NODE_BINARY: node };
  const go = new AuthoredGoTool(at("sdk"));
  const selected = resolve();
  const nameOf = (
    options: RunBuildOptions = {},
    execution: Partial<Execution> = {},
  ): string | undefined =>
    compiler.run(
      () =>
        RuntimeBuildInputs.create(
          {
            emit: true,
            env,
            forceEmitProvenance: true,
            isolateOutputsTo: at("private/first"),
            runtimeCacheDir: at("cache/runtime-builds"),
            ...options,
          },
          { ...selected, nativePlugins: [host()], ...execution },
        )?.identity(),
      (command) =>
        command.binary === node
          ? AuthoredDescriptorEvaluator.runtime(command.binary)
          : go.answer(command),
    );
  const name = (...request: Parameters<typeof nameOf>): string => {
    const named = nameOf(...request);
    assert.equal(typeof named, "string", "the request has a name");
    return named!;
  };

  // 1. The parts a caller names.
  const first = name();
  assert.equal(name(), first, "the same request");
  const other = { tsconfig: at("tsconfig.other.json") };
  const store = PluginContentIdentities.open({
    cacheDir: at("cache"),
    env,
    ordered: true,
    projectRoot: root,
  })!;
  const second = host({ name: "second" });
  const parts: [string, RunBuildOptions, Partial<Execution>?][] = [
    ["an argument", { passthrough: ["--strict", "true"] }],
    ["its value", { passthrough: ["--strict", "false"] }],
    ["the project", other, { ...resolve(other), nativePlugins: [host()] }],
    [
      "the folder of the arguments",
      {},
      {
        compilerSelection: {
          ...selected.compilerSelection,
          compilerArgsCwd: at("src"),
        },
      },
    ],
    [
      "the ttsc release",
      {},
      { identities: { ...store, version: `${store.version}-other` } },
    ],
    ["no host", {}, { nativePlugins: [] }],
    ["the host's config", {}, { nativePlugins: [host({ config: {} })] }],
    ["the host's name", {}, { nativePlugins: [second] }],
    ["two hosts", {}, { nativePlugins: [host(), second] }],
    ["their order", {}, { nativePlugins: [second, host()] }],
  ];
  const names = new Map([[first, "the first request"]]);
  for (const [part, options, execution] of parts) {
    const named = name(options, execution);
    assert.equal(names.get(named), undefined, `${part} is part of the name`);
    names.set(named, part);
  }
  assert.equal(name({}, { identities: store }), first, "the same release");

  // 2. The programs. The file clock advances first, so a kept digest is one
  // that the store could keep.
  const rewrite = (file: string, bytes: string): void => {
    compiler.settle();
    fs.writeFileSync(file, bytes);
  };
  for (const [program, file] of [
    ["the compiler", compiler.binary],
    ["the host", native],
    ["Node", node],
  ] as const) {
    const bytes = fs.readFileSync(file, "utf8");
    const before = name();
    rewrite(file, "x".repeat(bytes.length));
    assert.notEqual(name(), before, `${program} was replaced`);
    rewrite(file, bytes);
    // The compiler and Node are also named by their file, which was written.
    if (file === native) assert.equal(name(), before, "the same host again");
  }

  // 3. A response file is read for each request.
  const passthrough = ["@arguments.txt"];
  const answered = (): string =>
    name(
      { passthrough },
      { ...resolve({ passthrough }), nativePlugins: [host()] },
    );
  const strict = answered();
  rewrite(at("arguments.txt"), "--strict false\n");
  assert.notEqual(answered(), strict, "a response file says something else");
  rewrite(at("arguments.txt"), "--strict true\n");
  assert.equal(answered(), strict, "and the same again");

  // 4. A plugin source, proven under the Go that builds it.
  const plugin = at("plugin");
  const main = path.join(plugin, "main.go");
  TestProject.writeFiles(plugin, {
    "go.mod": "module example.com/p\n",
    "main.go": "package main\n",
  });
  const goScope = {
    cwd: () => root,
    env: {
      GOENV: at("go.settings"),
      GOTOOLCHAIN: "local",
      TTSC_GO_BINARY: go.binary,
    },
  };
  const goEnvironment = (directory: string, refresh?: boolean): string =>
    PluginBuildEnvironmentReadings.read(
      directory,
      refresh,
      undefined,
      goScope,
      // The project holds the clock probe, as in every unit without Go.
      (project) =>
        PluginContentIdentities.temporaryReference(project, new Map(), [])
          .references,
    );
  const stateOf = (): string =>
    go.run(() =>
      pluginSourceState(plugin, { environment: goEnvironment(plugin) }),
    );
  /** The name of a request whose load reported this state. */
  const reported = (state: string): string | undefined =>
    nameOf(
      { edges: { goEnvironment } },
      {
        pluginLoad: {
          deferredHostInputs: [],
          descriptorReadsDeclared: true,
          discoveryInputsComplete: true,
          hostInputHashes: {},
          hostInputRealpaths: {},
          hostInputs: [],
          nativePlugins: [],
          pluginSources: { [plugin]: state },
          project: selected.project,
        } as unknown as NonNullable<Execution["pluginLoad"]>,
      },
    );
  const state = stateOf();
  const sourced = reported(state);
  assert.equal(typeof sourced, "string", "the state of the source holds");
  assert.equal(reported(state), sourced, "and names the same build again");
  assert.equal(reported(`${state}0`), undefined, "a state of nothing");
  rewrite(main, "package main // edited\n");
  assert.equal(reported(state), undefined, "the source was edited");
  const edited = reported(stateOf());
  assert.equal(typeof edited, "string", "the build of the edited source");
  assert.notEqual(edited, sourced, "is another one");
  rewrite(main, "package main\n");
  assert.equal(reported(state), sourced, "the source is as it was");
  AuthoredGoTool.install(go.sdk, "another go");
  assert.equal(reported(state), undefined, "the Go tool was replaced");
  const rebuilt = reported(stateOf());
  assert.equal(typeof rebuilt, "string", "the build of the other Go");
  assert.notEqual(rebuilt, sourced, "is another one too");
  assert.deepEqual(compiler.taken(), [], "no compiler starts");
}
