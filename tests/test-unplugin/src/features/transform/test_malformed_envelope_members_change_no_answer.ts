import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { declaresCompleteDependencies } from "../../../../../packages/unplugin/src/core/transform/envelope/declaresCompleteDependencies";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeGraphIndexes";
import { isVolatileFile } from "../../../../../packages/unplugin/src/core/transform/envelope/isVolatileFile";
import { selectAffectedFiles } from "../../../../../packages/unplugin/src/core/transform/envelope/selectAffectedFiles";
import { selectDeclaredProjectInputKeys } from "../../../../../packages/unplugin/src/core/transform/envelope/selectDeclaredProjectInputKeys";
import { selectExternalInputPaths } from "../../../../../packages/unplugin/src/core/transform/envelope/selectExternalInputPaths";
import { selectFileDependencies } from "../../../../../packages/unplugin/src/core/transform/envelope/selectFileDependencies";
import { selectNotifiableAbsentInputs } from "../../../../../packages/unplugin/src/core/transform/envelope/selectNotifiableAbsentInputs";
import { selectPluginSourceInputs } from "../../../../../packages/unplugin/src/core/transform/envelope/selectPluginSourceInputs";
import { selectWatchInputs } from "../../../../../packages/unplugin/src/core/transform/envelope/selectWatchInputs";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { generationWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/generationWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies members of a compiler answer that break its schema add nothing to
 * any selection made from it.
 *
 * The answer of a producer arrives as JSON. One bad entry must not end the
 * build, and must not name a path that nobody read.
 *
 * 1. Author an answer, and a twin that carries the same facts between entries of a
 *    wrong type, empty names, foreign paths and proofs without a counterpart.
 * 2. Compare what each selection takes from the authored one with literals, and
 *    from the twin with the same values.
 * 3. Name one importer in two spellings, and contradict a proof under each.
 * 4. Ask an answer without a graph and one that is an exception.
 *
 * @evidence contracts/testing.md#behavioral-verification Every selection runs whole over an authored answer and real files.
 * @evidence contracts/testing.md#independent-expectations The authored answer names one path for each role, and each selection of it is written out. The twin adds no valid fact.
 * @evidence contracts/testing.md#distinguishing-cases Each list and each record of the graph, the dependencies and the plugin sources holds a wrong entry beside a valid one, so a reader that stops at the first or takes every one differs.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler starts.
 */
export function test_malformed_envelope_members_change_no_answer(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"include":["src"]}',
      "note.txt": "note\n",
      "external/c.d.ts": "declare const c: number;\n",
      "src/a.ts": 'import "./b";\n',
      "src/b.ts": "export {};\n",
      "src/other.ts": "export {};\n",
    }),
  );
  const at = (name: string): string => path.join(root, name);
  const plugin = at("plugin");
  const hash = "a".repeat(64);
  const authored: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: { "src/a.ts": "", "src/b.ts": "" },
    dependencies: { "src/a.ts": ["note.txt"] },
    dependenciesComplete: ["src/a.ts"],
    pluginSources: { [plugin]: "digest" },
    volatile: ["src/b.ts"],
    graph: {
      candidates: { "src/a.ts": ["src/missing.ts"] },
      configs: ["tsconfig.json"],
      edges: { "src/a.ts": ["src/b.ts"] },
      globals: ["external/c.d.ts"],
      inputHashes: { "src/b.ts": hash },
      inputObservations: { "src/a.ts": { fileExists: true } },
      inputProofFailures: { "external/c.d.ts": "unstable" },
      inputRealpaths: { "src/b.ts": at("src/b.ts") },
      resolutionInputs: ["missing.json"],
    },
  };
  const twin = {
    ...authored,
    dependencies: { "src/a.ts": [7, "", "note.txt"], "src/b.ts": "note.txt" },
    dependenciesComplete: [null, "", "src/a.ts"],
    pluginSources: { "": "digest", [at("other")]: 7, [plugin]: "digest" },
    volatile: [1, "", "src/b.ts"],
    graph: {
      candidates: { "src/a.ts": [{}, "", "src/missing.ts"], "src/b.ts": 5 },
      configs: ["", "tsconfig.json", 5],
      edges: { "src/a.ts": ["", 3, "src/b.ts"], "src/b.ts": "src/other.ts" },
      globals: [null, "external/c.d.ts"],
      inputHashes: {
        "src/a.ts": "short",
        "src/b.ts": hash,
        "src/missing.ts": hash,
        "tsconfig.json": hash,
        "src/other.ts": hash,
      },
      inputObservations: {
        "": { fileExists: true },
        "src/a.ts": { fileExists: true },
        "src/other.ts": { fileExists: true },
      },
      inputProofFailures: {
        "external/c.d.ts": "unstable",
        "src/a.ts": "No Reason",
        "src/other.ts": "unstable",
      },
      inputRealpaths: {
        "src/a.ts": at("src/a.ts"),
        "src/b.ts": at("src/b.ts"),
        "tsconfig.json": "tsconfig.json",
        "src/other.ts": at("src/other.ts"),
      },
      resolutionInputs: [false, "missing.json"],
    },
  } as unknown as ITtscCompilerTransformation.ISuccess;

  const membershipPolicy = readProjectMembershipPolicy(at("tsconfig.json"));
  const select = (result: ITtscCompilerTransformation.ISuccess) => {
    const props = { projectRoot: root, result };
    const state = envelopeDerivation(props);
    const graph = envelopeGraphIndexes(state, props);
    const files = ["src/a.ts", "src/b.ts", "src/other.ts"].map(at);
    const pluginSources = selectPluginSourceInputs(result);
    const cached = {
      ...props,
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy,
      tsconfig: at("tsconfig.json"),
    };
    const affected = selectAffectedFiles(
      state,
      graph,
      { projectRoot: root },
      result,
      [...pluginSources.keys()],
      new Set([at("note.txt")]),
    );
    return {
      absent: selectNotifiableAbsentInputs({
        ...props,
        filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      }),
      affected: files.filter(affected),
      complete: files.filter((file) =>
        declaresCompleteDependencies(state, { ...props, file }),
      ),
      declared: selectDeclaredProjectInputKeys({
        ...props,
        identities: state.identityContext,
        projectInputHashes: { "src/b.ts": hash, "src/other.ts": hash },
      }),
      dependencies: files.map((file) =>
        selectFileDependencies(
          state,
          { file, projectRoot: root },
          result.dependencies,
        ),
      ),
      external: selectExternalInputPaths({ ...props, membershipPolicy }),
      graph,
      handed: generationWatchInputs(cached).map((input) => input.file),
      pluginSources,
      reported: captureExternalInputSnapshot(
        cached,
        [at("note.txt"), at("tsconfig.json")],
        undefined,
      ).dependencies,
      volatile: files.filter((file) =>
        isVolatileFile(state, { ...props, file }),
      ),
      watched: files.map((file) => selectWatchInputs({ ...props, file })),
    };
  };
  const selected = select(authored);
  assert.deepEqual(selected.absent, {
    candidates: [at("missing.json"), at("src/missing.ts")],
    watched: [at("missing.json"), at("src"), at("src/missing.ts")],
  });
  assert.deepEqual(selected.affected, [at("src/a.ts")]);
  assert.deepEqual(selected.complete, [at("src/a.ts")]);
  assert.deepEqual(selected.declared, new Set(["src/b.ts"]));
  assert.deepEqual(selected.dependencies, [[at("note.txt")], [], []]);
  assert.ok(selected.external.includes(at("external/c.d.ts")));
  assert.equal(selected.external.includes(at("src/b.ts")), false);
  assert.deepEqual([...selected.pluginSources], [[plugin, "digest"]]);
  assert.ok(selected.handed.includes(plugin));
  assert.deepEqual(selected.reported, [at("note.txt")]);
  assert.deepEqual(selected.volatile, [at("src/b.ts")]);
  assert.ok(selected.watched[0]!.includes(at("note.txt")));
  assert.deepEqual([...selected.graph.inputProofs.keys()], [at("src/b.ts")]);
  assert.deepEqual(
    [...selected.graph.inputProofFailures],
    [[at("external/c.d.ts"), "unstable"]],
  );
  assert.deepEqual(select(twin), selected);

  const spelled = select({
    ...authored,
    graph: {
      ...authored.graph!,
      candidates: {
        "./src/a.ts": ["src/later.ts"],
        "src/a.ts": ["src/missing.ts"],
      },
      inputHashes: {
        "./src/b.ts": "b".repeat(64),
        "src/a.ts": hash,
        "src/b.ts": hash,
      },
      inputProofFailures: { "src/a.ts": "unstable" },
      inputRealpaths: {
        "./src/b.ts": at("src/b.ts"),
        "src/a.ts": at("src/a.ts"),
        "src/b.ts": at("src/b.ts"),
      },
    },
  });
  assert.deepEqual([...spelled.graph.candidatePositions.values()], [[0, 1]]);
  for (const name of ["src/later.ts", "src/missing.ts"])
    assert.ok(spelled.watched[0]!.includes(at(name)), `${name} is watched`);
  assert.equal(spelled.graph.inputProofs.size, 0, "a contradicted proof");
  assert.deepEqual(
    spelled.graph.inputProofConflicts,
    new Set([at("src/b.ts"), at("src/a.ts")]),
  );

  const bare: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: {},
  };
  assert.deepEqual(
    selectNotifiableAbsentInputs({
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      projectRoot: root,
      result: bare,
    }),
    { candidates: [], watched: [] },
  );
  const failed = {
    file: at("src/a.ts"),
    projectRoot: root,
    result: { type: "exception", error: new Error("supplied") } as const,
  };
  const state = envelopeDerivation(failed);
  assert.equal(declaresCompleteDependencies(state, failed), false);
  assert.equal(isVolatileFile(state, failed), false);
  assert.deepEqual(selectWatchInputs(failed), []);
}
