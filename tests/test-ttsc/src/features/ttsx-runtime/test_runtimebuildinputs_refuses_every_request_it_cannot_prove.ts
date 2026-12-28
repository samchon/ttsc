import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that a runtime build is stored and served only when its request, its
 * name and its result each carry the proof they need.
 *
 * Every refusal costs one compile. A refusal that is missing serves output of
 * other inputs, and nobody sees it (samchon/ttsc#2350).
 *
 * 1. Change one part of a provable request at a time and require no proof owner.
 * 2. Take the name of a request, then move each thing the name was read from.
 * 3. Judge results that lack or falsify one part of their report.
 * 4. Give a parked build back the observations it carried, and no others. Read the
 *    trace of a run after it, while the program writes beside its project, or
 *    before the next one where no clock can order the inputs or the request
 *    names a language.
 *
 * @evidence contracts/testing.md#behavioral-verification The production factory, its names and its admission run over a real project; no answer of theirs is replaced.
 * @evidence contracts/testing.md#independent-expectations Each row states its verdict as a literal beside the one thing it changes, and the unchanged request and result are accepted first.
 * @evidence contracts/testing.md#distinguishing-cases One row per option, load flag, configuration, moved input and report part; a checked and an emit-only build judge the same results differently.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; the authored compiler is resolved and read, and a command to it fails the case.
 */
export function test_runtimebuildinputs_refuses_every_request_it_cannot_prove(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": '{"compilerOptions":{},"include":["src"]}',
      "src/main.ts": "export const value = 1;\n",
      "descriptor.json": "first",
      "arguments.txt": "--strict true\n",
    }),
  );
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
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
  const selected = resolve();
  assert.equal(selected.tsgo.binary, compiler.binary);
  const request: RunBuildOptions = {
    emit: true,
    env: { E2E_INPUT: "on" },
    forceEmitProvenance: true,
    isolateOutputsTo: at("private/first"),
    runtimeCacheDir: at("cache/runtime-builds"),
  };
  const create = (
    options: RunBuildOptions = {},
    execution: Partial<Execution> = {},
  ) =>
    compiler.run(() =>
      RuntimeBuildInputs.create(
        { ...request, ...options },
        { ...selected, ...execution },
      ),
    );

  // 1. Requests. `loaded` is what a plugin load says it read.
  const load = (flags: Record<string, unknown> = {}): Partial<Execution> => ({
    pluginLoad: {
      deferredHostInputs: [],
      descriptorReadsDeclared: true,
      discoveryInputsComplete: true,
      hostInputHashes: {
        [at("descriptor.json")]: crypto
          .createHash("sha256")
          .update("first")
          .digest("hex"),
      },
      hostInputRealpaths: { [at("descriptor.json")]: at("descriptor.json") },
      hostInputs: [at("descriptor.json")],
      nativePlugins: [],
      pluginSources: {},
      project: selected.project,
      ...flags,
    } as unknown as NonNullable<Execution["pluginLoad"]>,
  });
  const host = (
    stage: "check" | "transform",
    capabilities: Record<string, unknown>,
  ): Partial<Execution> => ({
    nativePlugins: [
      {
        binary: at("descriptor.json"),
        capabilities,
        config: {},
        kind: "executable",
        name: "host",
        source: root,
        stage,
      } as unknown as ITtscLoadedNativePlugin,
    ],
  });
  const requests: [string, boolean, RunBuildOptions, Partial<Execution>?][] = [
    ["the plain request", true, {}],
    ["a complete plugin load", true, {}, load()],
    [
      "a check that observes",
      true,
      {},
      host("check", { checkObservations: true }),
    ],
    [
      "a transform that observes",
      true,
      {},
      host("transform", { emitObservations: true }),
    ],
    ["no store", false, { runtimeCacheDir: undefined }],
    [
      "a store below a file",
      false,
      { runtimeCacheDir: at("descriptor.json/runtime-builds") },
      { identities: undefined },
    ],
    ["public outputs", false, { isolateOutputsTo: undefined }],
    ["outputs without sources", false, { forceEmitProvenance: undefined }],
    ["a check only", false, { emit: false }],
    ["an unstated emit", false, { emit: undefined }],
    ["a format", false, { format: true }],
    ["a shown configuration", false, { passthrough: ["--showConfig"] }],
    ["a printed trace", false, { passthrough: ["--traceResolution", "true"] }],
    ["an unknown option", false, { passthrough: ["--noSuchOption"] }],
    [
      "a failed plugin load",
      false,
      {},
      {
        pluginSetupFailure: {
          diagnostics: [],
          status: 2,
          stderr: "failed",
          stdout: "",
        },
      },
    ],
    [
      "an unread project selection",
      false,
      {},
      {
        compilerSelection: {
          ...selected.compilerSelection,
          inspectionError: new Error("unread"),
        },
      },
    ],
    [
      "an incomplete discovery",
      false,
      {},
      load({ discoveryInputsComplete: false }),
    ],
    ["an undeclared read", false, {}, load({ descriptorReadsDeclared: false })],
    ["an incomplete record", false, {}, load({ observationsComplete: false })],
    [
      "a workspace to replay",
      false,
      {},
      load({ workspaceReplayRequired: true }),
    ],
    [
      "a host input without its hash",
      false,
      {},
      load({ hostInputs: [at("descriptor.json"), at("package.json")] }),
    ],
    [
      "a host input without its place",
      false,
      {},
      load({ hostInputRealpaths: {} }),
    ],
    [
      "one that is proven later",
      true,
      {},
      load({
        deferredHostInputs: [at("package.json")],
        hostInputs: [at("descriptor.json"), at("package.json")],
      }),
    ],
    ["a silent check", false, {}, host("check", { emitObservations: true })],
    [
      "a silent transform",
      false,
      {},
      host("transform", { checkObservations: true }),
    ],
  ];
  for (const [name, provable, options, execution] of requests)
    assert.equal(create(options, execution) !== undefined, provable, name);

  // 2. Names.
  const nameOf = (proof: ReturnType<typeof create>): string | undefined =>
    compiler.run(() => proof!.identity());
  const plain = nameOf(create());
  assert.equal(typeof plain, "string");
  assert.equal(
    nameOf(create({ isolateOutputsTo: at("private/second") })),
    plain,
    "the private folder of a run is no part of the name",
  );
  assert.notEqual(
    nameOf(create({ isolateOutputsTo: at("private/deeper/third") })),
    plain,
    "its depth is, because source maps are relative to it",
  );
  assert.notEqual(nameOf(create({ passthrough: ["--strict", "true"] })), plain);

  for (const [index, option] of [
    "runExternalCode",
    "generateTrace",
    "generateCpuProfile",
    "pprofDir",
    "diagnostics",
    "extendedDiagnostics",
    "traceResolution",
    "explainFiles",
    "listFiles",
    "listEmittedFiles",
  ].entries())
    for (const value of [true, false]) {
      const tsconfig = at(`tsconfig.${index}.${value}.json`);
      fs.writeFileSync(
        tsconfig,
        JSON.stringify({
          compilerOptions: { [option]: value },
          include: ["src"],
        }),
      );
      assert.equal(
        nameOf(create({ tsconfig }, resolve({ tsconfig }))) === undefined,
        value,
        `${option}: ${value}`,
      );
    }

  const described = create({}, load());
  assert.equal(typeof nameOf(described), "string");
  fs.writeFileSync(at("descriptor.json"), "other");
  assert.equal(nameOf(described), undefined, "a descriptor input moved");
  fs.writeFileSync(at("descriptor.json"), "first");
  assert.equal(typeof nameOf(described), "string", "and holds again");
  assert.equal(
    nameOf(
      create(
        {},
        load({
          hostInputRealpaths: { [at("descriptor.json")]: at("elsewhere.json") },
        }),
      ),
    ),
    undefined,
    "a descriptor input lay elsewhere",
  );

  // A build that runs while a descriptor is loaded is never stored.
  for (const [value, named] of [
    ["1", false],
    ["0", true],
  ] as const)
    assert.equal(
      nameOf(create({ env: { TTSC_PLUGIN_DESCRIPTOR_LOAD: value } })) !==
        undefined,
      named,
      `a descriptor load: ${value}`,
    );

  // A host runs in Node. An untrusted option keeps the answer of an earlier
  // probe out, so each name asks the Node it is given.
  const inNode = create(
    { env: { NODE_OPTIONS: "--import ./preload.mjs" } },
    host("check", { checkObservations: true }),
  )!;
  for (const registerHooks of [true, false])
    assert.equal(
      answerCommands(
        ({ binary }) => assert.fail(`an unexpected command: ${binary}`),
        inNode.identity,
        () => ({
          stdout: JSON.stringify({
            bun: false,
            executable: at("arguments.txt"),
            registerHooks,
          }),
        }),
      ) !== undefined,
      registerHooks,
      `a Node that takes hooks: ${registerHooks}`,
    );

  // No Go command is answered here, so the state of a source is not proven.
  fs.mkdirSync(at("plugin"));
  assert.equal(
    nameOf(create({}, load({ pluginSources: { [at("plugin")]: "state" } }))),
    undefined,
    "a plugin source has another state",
  );

  const passthrough = ["@arguments.txt"];
  const answered = create({ passthrough }, resolve({ passthrough }));
  assert.equal(typeof nameOf(answered), "string");
  fs.writeFileSync(at("arguments.txt"), "--strict false\n");
  assert.equal(nameOf(answered), undefined, "a response file moved");

  // 3. Results.
  const source = at("src/main.ts");
  const output = at("private/first/main.js");
  const passed: TtscBuildResult = {
    diagnostics: [],
    emittedSources: { [output]: [source] },
    status: 0,
    stderr: "",
    stdout: "",
  };
  const failed = { ...passed, processCompletedNormally: true, status: 2 };
  const sources = (value: unknown): TtscBuildResult => ({
    ...passed,
    emittedSources: { [output]: value as string[] },
  });
  const graph = (value: unknown): TtscBuildResult => ({
    ...passed,
    graph: value as NonNullable<TtscBuildResult["graph"]>,
  });
  const checked = create()!;
  const unchecked = create({ skipDiagnosticsCheck: true })!;
  const hosted = create({}, host("transform", { emitObservations: true }))!;
  const admissions: [string, typeof checked, TtscBuildResult, boolean][] = [
    ["a passed build", checked, passed, true],
    ["no output", checked, { ...passed, emittedSources: {} }, true],
    ["a failed check", checked, failed, false],
    ["the same without a check", unchecked, failed, true],
    ["a stopped compiler", unchecked, { ...passed, status: 2 }, false],
    [
      "unknown outputs",
      checked,
      { ...passed, emittedSources: undefined },
      false,
    ],
    [
      "a check that ended before the emit",
      unchecked,
      { ...failed, checkFailed: true, emittedSources: undefined },
      true,
    ],
    ["an output without an owner", checked, sources([]), false],
    ["an output with a broken owner", checked, sources(source), false],
    ["a relative owner", checked, sources(["src/main.ts"]), false],
    ["one relative owner of two", checked, sources([source, "main.ts"]), false],
    ["an owner that is no path", checked, sources([1]), false],
    [
      "an output whose proof failed",
      checked,
      { ...passed, emittedSourceProofFailures: { [output]: "moved" } },
      false,
    ],
    [
      "an incomplete record",
      checked,
      { ...passed, observationsComplete: false },
      false,
    ],
    [
      "an unread input",
      checked,
      graph({ inputProofFailures: { a: "b" } }),
      false,
    ],
    [
      "a variable as it was",
      checked,
      { ...passed, environmentInputs: { E2E_ABSENT: null, E2E_INPUT: "on" } },
      true,
    ],
    [
      "a variable of another value",
      checked,
      { ...passed, environmentInputs: { E2E_INPUT: "off" } },
      false,
    ],
    ["a host without a graph", hosted, passed, false],
    ["a host with an empty graph", hosted, graph({}), false],
    ["a host with its inputs", hosted, graph({ inputObservations: {} }), true],
  ];
  for (const [name, proof, result, admitted] of admissions)
    assert.equal(proof.admit(result, at("private/first")), admitted, name);
  assert.equal(checked.environmentValue("E2E_INPUT"), "on");

  const refused: TtscBuildResult = {
    ...failed,
    checkFailed: true,
    compilerObservations: {},
    typeScriptDiagnosticsReported: true,
  };
  const kept: [string, TtscBuildResult, boolean, boolean][] = [
    ["a passed build", passed, true, true],
    ["a failed build", failed, false, true],
    ["a stopped compiler", { ...passed, status: 2 }, false, false],
    ["a reported refusal", refused, false, true],
    [
      "a refusal without its report",
      { ...refused, typeScriptDiagnosticsReported: undefined },
      false,
      false,
    ],
    [
      "a refusal without observations",
      { ...refused, compilerObservations: undefined },
      false,
      false,
    ],
    [
      "a refusal with incomplete ones",
      { ...refused, observationsComplete: false },
      false,
      false,
    ],
  ];
  for (const [name, result, afterCheck, withoutCheck] of kept)
    assert.deepEqual(
      [checked.storable(result), unchecked.storable(result)],
      [afterCheck, withoutCheck],
      name,
    );

  // 4. A native host reports its own reads, so only the compiler is traced.
  assert.equal(compiler.run(hosted.beforeBuild), undefined);
  assert.equal(typeof compiler.run(checked.beforeBuild), "function");
  const observations = { [source]: { fileExists: true } };
  const manifests = { [at("package.json")]: "projection" };
  const parked: [string, unknown, boolean, boolean][] = [
    ["no state", null, false, false],
    ["no observations", { observations: null, manifests }, false, false],
    ["a list of observations", { observations: [], manifests }, false, false],
    ["a trace without its clock", { trace: "" }, false, false],
    ["both", { observations, manifests }, true, true],
    ["no manifest", { observations, manifests: {} }, true, false],
    ["a list of manifests", { observations, manifests: [] }, true, false],
    ["a broken manifest", { observations, manifests: { a: 1 } }, true, false],
  ];
  for (const [name, state, observed, projected] of parked) {
    const recorded = checked.recordParked(passed, state);
    assert.deepEqual(
      [recorded.compilerObservations, recorded.manifestProjections],
      [observed ? observations : undefined, projected ? manifests : undefined],
      name,
    );
    assert.equal(checked.record(passed), passed, `${name}: used once`);
  }
  const own = { ...passed, compilerObservations: {} };
  assert.equal(
    checked.recordParked(own, { observations, manifests }),
    own,
    "a result keeps what its producer reported",
  );
  assert.deepEqual(compiler.taken(), [], "no compiler starts");

  // The trace of the emitting run, read after it. A clock reference taken
  // before the compile must show that no input moved since.
  compiler.settle();
  const clocked = create()!;
  const marker = at(
    `cache/runtime-builds/pretrace-${crypto
      .createHash("sha256")
      .update(nameOf(clocked)!)
      .digest("hex")}`,
  );
  const library = path.join(path.dirname(compiler.binary), "lib.d.ts");
  const listing = [library, source, ""].join("\n");
  const report = compiler.run(clocked.beforeBuild)!;
  type State = { trace?: string; references: [string, string][] };
  report(listing, 1);
  assert.equal((clocked.parked() as State).trace, undefined, "a failed run");
  report(listing, 0);
  // The program runs now. It writes beside its config, and another one beside
  // the project (samchon/ttsc#2897).
  fs.writeFileSync(at("run.log"), "");
  fs.rmSync(fs.mkdtempSync(`${root}-beside-`), { recursive: true });
  // A parked state lies in a file until another process reads it.
  const state = JSON.parse(JSON.stringify(clocked.parked())) as State;
  const replayed = (result: TtscBuildResult): string | undefined =>
    checked.replay(result, at("private/first"));
  assert.equal(replayed(passed), "", "a result without observations");
  assert.deepEqual(
    checked.replaySteps!(passed, at("private/first")).next(),
    { done: true, value: "" },
    "nor does it have a step",
  );
  const proven = create()!.recordParked(passed, state);
  assert.equal(proven.compilerObservations?.[source]?.readFile?.ok, true);
  assert.equal(replayed(proven), undefined, "nothing moved");

  const moved = state.references.map(([device]) => [device, "0"]);
  assert.equal(
    clocked.recordParked(passed, { ...state, references: moved }),
    passed,
    "an input moved after the reference",
  );
  assert.equal(fs.existsSync(marker), false, "the next run can prove it");
  assert.equal(
    clocked.recordParked(passed, { ...state, references: [] }),
    passed,
    "no clock tells the time of this device",
  );
  assert.equal(fs.existsSync(marker), true, "nor will it in the next run");

  // So the next build asks for the trace before its compile.
  assert.equal(compiler.run(clocked.beforeBuild), undefined);
  const tracing = [
    "--listFilesOnly",
    "true",
    "--listEmittedFiles",
    "false",
    "--traceResolution",
    "true",
    "--locale",
    "en",
  ];
  assert.deepEqual(
    compiler.taken().map(({ args }) => args.slice(-8)),
    [tracing],
  );
  // A compiler told a language would trace in it, so it never traces its emit
  // (samchon/ttsc#2914).
  const localized = { passthrough: ["--locale", "ko"] };
  const translated = create(localized, resolve(localized))!;
  assert.equal(typeof nameOf(translated), "string");
  assert.equal(compiler.run(translated.beforeBuild), undefined);
  assert.deepEqual(
    compiler
      .taken()
      .map(({ args }) => [args.includes("ko"), args.slice(-8)] as const),
    [[true, tracing]],
  );
  assert.equal(
    translated.record(passed).compilerObservations?.[source]?.readFile?.ok,
    true,
  );
  const asked = clocked.record(passed);
  assert.equal(asked.compilerObservations?.[source]?.readFile?.ok, true);
  assert.equal(replayed(asked), undefined);
  for (const reply of [
    { status: 1, stdout: listing },
    { signal: "SIGKILL" as const, stdout: listing },
    { error: new Error("not started"), stdout: listing },
  ]) {
    answerCommands(() => reply, clocked.beforeBuild);
    assert.equal(clocked.record(passed), passed, "no answer, no observations");
  }
  answerCommands(() => {
    throw new Error("the command could not be set up");
  }, clocked.beforeBuild);
  assert.equal(clocked.record(passed), passed, "nor after a failed setup");
  fs.writeFileSync(source, "export const value = 2;\n");
  assert.equal(replayed(asked), source, "the source moved");

  fs.rmSync(compiler.binary);
  assert.equal(nameOf(checked), undefined, "the compiler is gone");
}
