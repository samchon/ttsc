import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies that adding compiler questions does not grow the stored graph. The
 * runtime already replays those questions from its compiler record (#3293).
 *
 * 1. Record a native build with mixed compiler and plugin questions.
 * 2. Grow the compiler population and compare serialized graph sizes.
 * 3. Change a compiler candidate and a native input separately.
 * 4. Refuse missing, conflicting and failed proofs, including parked builds.
 *
 * @evidence contracts/testing.md#behavioral-verification The runtime factory records fresh and parked host reports. Admission and compiler replay use actual file changes on the serialized results.
 * @evidence contracts/testing.md#independent-expectations Only native predicates need graph storage. The same two native reads require the same space with or without unrelated compiler questions.
 * @evidence contracts/testing.md#distinguishing-cases Relative and absolute keys, overlapping input kinds, complete and absent maps, proof failures and edits distinguish projection from losing a dependency.
 * @evidence contracts/testing.md#execution-ownership This unit owns its files and supplies the native producer report in process. No host starts.
 */
export function test_runtimebuildinputs_store_only_native_graph_questions(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "tsconfig.json": '{"files":["main.ts"]}',
      "main.ts": "export {};",
      "rules.json": "first",
    }),
  );
  const at = (name: string) => path.join(root, name);
  const emit = at("emit");
  const compiler = new AuthoredCompiler(root);
  const proof = compiler.run(() =>
    RuntimeBuildInputs.create(
      {
        emit: true,
        forceEmitProvenance: true,
        isolateOutputsTo: emit,
        runtimeCacheDir: at("cache"),
      },
      {
        ...BuildExecution.resolveExecutionContext({
          cwd: root,
          env: { TTSC_TSGO_BINARY: undefined },
          plugins: false,
        }),
        nativePlugins: [
          {
            binary: compiler.binary,
            capabilities: { emitObservations: true },
            config: {},
            kind: "executable",
            source: root,
            stage: "transform",
          },
        ],
      },
    ),
  );
  assert.ok(proof);
  const source = at("main.ts");
  const rules = at("rules.json");
  const native = (file: string) => ({
    nativePredicates: [
      {
        version: 1 as const,
        kind: "file" as const,
        digest: crypto
          .createHash("sha256")
          .update(fs.readFileSync(file))
          .digest("hex"),
        realpath: file,
        identityStable: true,
        scope: "cache" as const,
      },
    ],
  });
  const predicates = { "main.ts": native(source), [rules]: native(rules) };
  const answers: NonNullable<TtscBuildResult["compilerObservations"]> = {
    [source]: { fileExists: true },
  };
  const graph: NonNullable<TtscBuildResult["graph"]> = {
    configs: [at("tsconfig.json")],
    edges: { "main.ts": [] },
    globals: [],
    candidates: { "main.ts": [] },
    inputObservations: {
      ...predicates,
      "main.ts": { ...predicates["main.ts"], fileExists: true },
    },
    inputHashes: {},
    inputRealpaths: {},
  };
  const fresh: TtscBuildResult = {
    status: 0,
    diagnostics: [],
    stderr: "",
    stdout: "",
    graph,
    compilerObservations: answers,
    emittedSources: { [at("emit/main.js")]: [source] },
  };
  const small = proof.record(fresh);
  const bytes = Buffer.byteLength(JSON.stringify(small.graph));
  for (let i = 0; i < 128; ++i) {
    const name = `candidate-${i}.ts`;
    answers[at(name)] = { fileExists: false };
    graph.inputObservations![name] = { fileExists: false };
    graph.inputHashes![name] = null;
    graph.inputRealpaths![name] = null;
    graph.candidates!["main.ts"]!.push(name);
    graph.edges[name] = [];
  }
  const original = JSON.stringify(fresh);
  const candidate = at("candidate-127.ts");
  for (const record of [
    (result: TtscBuildResult) => proof.record(result),
    (result: TtscBuildResult) => proof.recordParked(result, {}),
  ]) {
    const stored: TtscBuildResult = JSON.parse(JSON.stringify(record(fresh)));
    assert.equal(
      Buffer.byteLength(JSON.stringify(stored.graph)),
      bytes,
      "runtime record repeated compiler graph inputs",
    );
    assert.deepEqual(stored.graph?.inputObservations, predicates);
    assert.deepEqual(stored.compilerObservations, answers);
    assert.equal(JSON.stringify(fresh), original);
    assert.equal(proof.admit(stored, emit), true);
    assert.equal(proof.replay(stored, emit), undefined);
    fs.writeFileSync(candidate, "export {};");
    assert.equal(proof.replay(stored, emit), candidate);
    fs.unlinkSync(candidate);
    fs.writeFileSync(rules, "second");
    assert.equal(proof.admit(stored, emit), false);
    fs.writeFileSync(rules, "first");
    assert.equal(proof.admit(stored, emit), true);
    const accepts = (changes: Partial<typeof graph>): boolean =>
      proof.admit(record({ ...fresh, graph: { ...graph, ...changes } }), emit);
    const empty = { inputHashes: {}, inputRealpaths: {} };
    assert.equal(accepts({ ...empty, inputObservations: {} }), true);
    assert.equal(accepts({ ...empty, inputObservations: undefined }), false);
    // An input that the graph names without an observation proves nothing.
    for (const stated of [
      { inputHashes: { "ghost.ts": null }, inputRealpaths: {} },
      { inputHashes: {}, inputRealpaths: { "ghost.ts": null } },
    ] as Partial<typeof graph>[])
      assert.equal(accepts(stated), false, JSON.stringify(stated));
    assert.equal(accepts({ inputProofFailures: { bad: "changed" } }), false);
    assert.equal(
      accepts({
        ...empty,
        inputObservations: { "main.ts": { fileExists: false } },
      }),
      false,
    );
    assert.equal(
      record({ ...fresh, compilerObservations: undefined }).graph,
      graph,
    );
  }
}
