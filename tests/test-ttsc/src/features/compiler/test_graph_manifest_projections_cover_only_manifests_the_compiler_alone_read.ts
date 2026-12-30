import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { graphManifestProjections } from "../../../../../packages/ttsc/src/compiler/internal/input/graphManifestProjections";
import {
  compilerInputTextHash,
  packageManifestProjection,
} from "../../../../../packages/ttsc/src/internal/compilerInput";
import type { ITtscCompilerTransformation } from "../../../../../packages/ttsc/src/structures/ITtscCompilerTransformation";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the compiler's read of a `package.json` gets its decoder's member
 * projection only where the compiler alone read it, as package metadata, and
 * only from the bytes its recorded hash names.
 *
 * A graph's read of a manifest named its whole text, so an edit to
 * `description` failed the read and the whole project compiled again. A
 * manifest another rule reads as well must keep its whole text.
 *
 * 1. Write manifests the compiler read as package metadata, one it imported as a
 *    JSON module, one in the configuration chain, a content mapper's, one
 *    edited after its read, one removed after it, one that is no JSON object,
 *    one whose read failed, and a source file.
 * 2. Project a graph recording each read.
 * 3. Only the metadata manifests carry the projection of the line's members; a
 *    differently cased member spelling counts as the member under a
 *    case-insensitive graph, and a graph with nothing to project is returned as
 *    it was.
 *
 * @evidence contracts/testing.md#behavioral-verification The producer step runs on real manifests on disk and a graph shaped as the built-in host reports it.
 * @evidence contracts/testing.md#independent-expectations Each expected projection is the line's projection of the bytes the test wrote; the excluded reads follow from who else reads each file, written literally.
 * @evidence contracts/testing.md#distinguishing-cases A metadata read, an imported module, a config, a mapper manifest, a moved file, a removed file, a manifest without a projection, a failed read, a non-manifest, a case-variant member spelling and an empty graph each exercise one decision.
 * @evidence contracts/testing.md#execution-ownership Unit test over a temporary directory; no compiler, host or Go build runs.
 */
export function test_graph_manifest_projections_cover_only_manifests_the_compiler_alone_read(): void {
  const root = TestProject.tmpdir("ttsc-graph-manifests-");
  const write = (file: string, value: object | string): Buffer => {
    const absolute = path.join(root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(
      absolute,
      typeof value === "string" ? value : JSON.stringify(value, null, 2),
    );
    return fs.readFileSync(absolute);
  };
  const bytes = {
    project: write("package.json", { name: "app", description: "x" }),
    dependency: write("node_modules/dep/package.json", {
      name: "dep",
      types: "index.d.ts",
    }),
    imported: write("data/package.json", { name: "data", description: "x" }),
    config: write("base/package.json", { name: "base", tsconfig: "x.json" }),
    mapper: write("node_modules/mapper/package.json", { name: "mapper" }),
    moved: write("node_modules/moved/package.json", { name: "moved" }),
    source: write("src/main.ts", "export {};\n"),
    removed: write("node_modules/removed/package.json", { name: "removed" }),
    list: write("node_modules/list/package.json", '["name"]'),
  };
  const recorded = Object.fromEntries(
    Object.entries(bytes).map(([name, value]) => [
      name,
      compilerInputTextHash(value),
    ]),
  );
  write("node_modules/moved/package.json", { name: "moved", description: "y" });
  fs.rmSync(path.join(root, "node_modules/removed/package.json"));
  const read = (
    hash: string,
  ): ITtscCompilerTransformation.IInputObservation => ({
    readFile: { hash, ok: true },
  });
  const graph: ITtscCompilerTransformation.IReferenceGraph = {
    edges: { "src/main.ts": ["data/package.json"] },
    configs: ["tsconfig.json", "base/package.json"],
    globals: [],
    contentMapperInputs: ["node_modules/mapper/package.json"],
    inputObservations: {
      "package.json": read(recorded.project!),
      "node_modules/dep/package.json": read(recorded.dependency!),
      "data/package.json": read(recorded.imported!),
      "base/package.json": read(recorded.config!),
      "node_modules/mapper/package.json": read(recorded.mapper!),
      "node_modules/moved/package.json": read(recorded.moved!),
      "node_modules/removed/package.json": read(recorded.removed!),
      "node_modules/list/package.json": read(recorded.list!),
      "node_modules/absent/package.json": { readFile: { ok: false } },
      "src/main.ts": read(recorded.source!),
    },
  };

  const projected = graphManifestProjections(graph, root, "7.1");
  const ledger = new TestFailureLedger();
  for (const [file, expected] of [
    ["package.json", packageManifestProjection(bytes.project, "7.1")],
    [
      "node_modules/dep/package.json",
      packageManifestProjection(bytes.dependency, "7.1"),
    ],
    ["data/package.json", undefined],
    ["base/package.json", undefined],
    ["node_modules/mapper/package.json", undefined],
    ["node_modules/moved/package.json", undefined],
    ["node_modules/removed/package.json", undefined],
    ["node_modules/list/package.json", undefined],
    ["src/main.ts", undefined],
  ] as const)
    ledger.row(file, () => {
      const observed = projected.inputObservations?.[file]?.readFile;
      assert.ok(observed?.ok === true);
      assert.equal(observed.manifestProjection, expected);
    });
  ledger.throwIfFailed("projections of the recorded reads");
  assert.deepEqual(
    projected.inputObservations?.["node_modules/absent/package.json"],
    { readFile: { ok: false } },
  );
  // The recorded hash is kept beside the projection.
  assert.equal(
    projected.inputObservations?.["package.json"]?.readFile?.ok === true &&
      projected.inputObservations["package.json"].readFile.hash,
    recorded.project,
  );
  // A member spelled in another case is the same file to a case-insensitive
  // compiler.
  const insensitive = graphManifestProjections(
    {
      ...graph,
      edges: { "src/main.ts": ["DATA/Package.json"] },
      useCaseSensitiveFileNames: false,
    },
    root,
    "7.1",
  );
  const imported = insensitive.inputObservations?.["data/package.json"];
  assert.equal(
    imported?.readFile?.ok === true
      ? imported.readFile.manifestProjection
      : undefined,
    undefined,
  );

  // Nothing to project leaves the graph as it was.
  const plain = { edges: {}, configs: [], globals: [] };
  assert.equal(graphManifestProjections(plain, root, "7.1"), plain);
  const unread = {
    ...plain,
    inputObservations: { "src/main.ts": read(recorded.source!) },
  };
  assert.equal(graphManifestProjections(unread, root, "7.1"), unread);
}
