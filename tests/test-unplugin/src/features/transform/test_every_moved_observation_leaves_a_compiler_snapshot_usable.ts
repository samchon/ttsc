import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import type { TtscGenerationProofFailure } from "../../../../../packages/unplugin/src/core/transform/generation/TtscGenerationProofFailure";
import { compilerSnapshotFailureClassifier } from "../../../../../packages/unplugin/src/core/transform/generation/compilerSnapshotFailureClassifier";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a compiler snapshot stays usable for its own delivery whichever
 * observation of a recorded input the disk has left behind.
 *
 * The snapshot of the external inputs reports each such observation under a
 * name of its own. A name that the judgment does not know refuses the whole
 * snapshot, and the project compiles again although one text was compiled.
 *
 * 1. Record one observation of each kind that the disk no longer holds, capture
 *    the external inputs and judge the failure they report.
 * 2. Judge the same failure for an input that the compiler did not record.
 * 3. Judge a name outside the list for a recorded input.
 *
 * @evidence contracts/testing.md#behavioral-verification captureExternalInputSnapshot replays authored observations on real files, and the classifier of the same result judges what it reports.
 * @evidence contracts/testing.md#independent-expectations The unit writes the file and the folder, so it knows which statement about them is wrong. The names stand as literals beside the observation that they belong to.
 * @evidence contracts/testing.md#distinguishing-cases Every kind of observation has a row. The same name for an unrecorded input, and two unknown names for a recorded one, still refuse.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. No compiler runs.
 */
export function test_every_moved_observation_leaves_a_compiler_snapshot_usable(): void {
  type Observation = ITtscCompilerTransformation.IInputObservation;
  type Native = NonNullable<Observation["nativePredicates"]>[number];
  type Kind = TtscGenerationProofFailure["kind"];
  const root = TestProject.physicalPath(
    TestProject.createProject({ "outside/input.ts": "export {};\n" }),
  );
  const folder = path.join(root, "outside");
  const file = path.join(folder, "input.ts");
  const other = "0".repeat(64);
  const native = (kind: Native["kind"], realpath: string): Observation => ({
    nativePredicates: [
      {
        version: 1,
        kind,
        digest: other,
        identityStable: true,
        realpath,
        scope: "watch",
      },
    ],
  });
  const moved: [string, Observation, Kind][] = [
    [file, native("file", file), "graph-native-file-changed"],
    [folder, native("directory", folder), "graph-native-directory-changed"],
    [file, native("entry", file), "graph-native-entry-changed"],
    [file, native("optional-file", file), "graph-native-optional-file-changed"],
    [
      folder,
      { accessibleEntries: { directories: [], files: [] } },
      "graph-accessible-entries-changed",
    ],
    [file, { fileExists: false }, "graph-file-exists-changed"],
    [file, { directoryExists: true }, "graph-directory-exists-changed"],
    [file, { stat: "missing" }, "graph-stat-changed"],
    [file, { readFile: { ok: true, hash: other } }, "graph-read-file-changed"],
    [file, { realpath: { ok: true, path: root } }, "graph-realpath-changed"],
  ];
  const ledger = new TestFailureLedger();
  for (const [input, observation, kind] of moved)
    ledger.row(kind, () => {
      const cached = createGeneration(root, input, observation);
      const { complete, failures } = captureExternalInputSnapshot(
        cached,
        [input],
        undefined,
      );
      assert.equal(complete, false, "the generation is not reusable");
      assert.deepEqual(
        failures.entries.map((failure) => failure.kind),
        [kind],
      );
      assert.equal(
        failures.snapshotCompatible,
        true,
        "an input that only moved leaves the snapshot usable",
      );
      const judge = cached.snapshotFailureClassifier!;
      const foreign = path.join(root, "unrecorded.ts");
      assert.equal(judge({ domain: "external", kind, path: foreign }), false);
      for (const unknown of ["graph-proof-missing", "graph-owner-changed"])
        assert.equal(
          judge({ domain: "external", kind: unknown as Kind, path: input }),
          false,
          unknown,
        );
    });
  ledger.throwIfFailed("a moved observation refused the snapshot");
}

/** A generation whose compiler asked one observation of one absent candidate. */
function createGeneration(
  root: string,
  input: string,
  observation: ITtscCompilerTransformation.IInputObservation,
): TtscCachedProjectTransform {
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: {},
    graph: {
      candidates: { "main.ts": [input] },
      compilationSnapshot: "snapshot",
      configs: [],
      edges: {},
      globals: [],
      inputObservations: { [input]: observation },
    },
  };
  return {
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: {},
    membershipPolicy: {
      excludedDirectories: [],
      inputExtensions: [".ts"],
      sources: [],
    },
    projectRoot: root,
    result,
    snapshotFailureClassifier: compilerSnapshotFailureClassifier(result, root),
    tsconfig: path.join(root, "tsconfig.json"),
  };
}
