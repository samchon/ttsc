import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { answerCommands } from "../../internal/answerCommands";
import { authorRuntimeBuild } from "../../internal/authorRuntimeBuild";

/**
 * Verifies that a runtime build is stored and served only when its request, its
 * name and its result each carry the proof they need.
 *
 * Every refusal costs one compile. A refusal that is missing serves output of
 * other inputs, and nobody sees it (samchon/ttsc#2350).
 *
 * 1. Change one part of a provable request at a time and require no proof owner.
 * 2. Take the name of a request, then move each thing the name was read from.
 * 3. Judge results that lack or falsify one part of their report, and graphs of a
 *    host after they were recorded.
 *
 * @evidence contracts/testing.md#behavioral-verification The production factory, its names and its admission run over a real project; no answer of theirs is replaced.
 * @evidence contracts/testing.md#independent-expectations Each row states its verdict as a literal beside the one thing it changes, and the unchanged request and result are accepted first.
 * @evidence contracts/testing.md#distinguishing-cases One row per option, load flag, configuration, moved input and report part; a checked and an emit-only build judge the same results differently.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; the authored compiler is resolved and read, and a command to it fails the case.
 */
export function test_runtimebuildinputs_refuses_every_request_it_cannot_prove(): void {
  const { compiler, at, resolve, selected, create, nameOf, host } =
    authorRuntimeBuild({
      "descriptor.json": "first",
      "arguments.txt": "--strict true\n",
    });
  type Execution = typeof selected;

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
  assert.notEqual(
    nameOf(create({ skipDiagnosticsCheck: true })),
    plain,
    "an emit without its check must not pass for one with it",
  );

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

  // A host's graph is stored without the questions that the compiler answered,
  // and a gap in its report must outlast that.
  const complete: NonNullable<TtscBuildResult["graph"]> = {
    configs: [at("tsconfig.json")],
    edges: { "src/main.ts": [] },
    globals: [],
    inputHashes: {},
    inputObservations: { "src/main.ts": { fileExists: true } },
    inputRealpaths: {},
  };
  for (const [name, change, admitted] of [
    ["a complete graph", {}, true],
    ["no question", { inputObservations: {} }, true],
    ["no record of its questions", { inputObservations: undefined }, false],
    [
      "a hash of an input it did not observe",
      { inputHashes: { "ghost.ts": null } },
      false,
    ],
    ["a place of one", { inputRealpaths: { "ghost.ts": null } }, false],
    ["a failed proof", { inputProofFailures: { bad: "changed" } }, false],
    [
      "another answer than the compiler's",
      { inputObservations: { "src/main.ts": { fileExists: false } } },
      false,
    ],
  ] as [string, Partial<typeof complete>, boolean][]) {
    const reported = {
      ...passed,
      compilerObservations: { [source]: { fileExists: true } },
      graph: { ...complete, ...change },
    };
    for (const [record, result] of [
      ["fresh", hosted.record(reported)],
      ["parked", hosted.recordParked(reported, {})],
    ] as const)
      assert.equal(
        hosted.admit(result, at("private/first")),
        admitted,
        `${name}, ${record}`,
      );
  }

  assert.deepEqual(compiler.taken(), [], "no compiler starts");
  fs.rmSync(compiler.binary);
  assert.equal(nameOf(checked), undefined, "the compiler is gone");
}
