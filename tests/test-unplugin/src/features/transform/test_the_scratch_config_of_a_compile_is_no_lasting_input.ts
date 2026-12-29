import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeGraphIndexes";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { removeCaptureScratch } from "../../../../../packages/unplugin/src/core/transform/generation/removeCaptureScratch";
import { compilerInputRealpathObservation } from "../../../../../packages/unplugin/src/core/transform/inputs/compilerInputRealpathObservation";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

type Observation = ITtscCompilerTransformation.IInputObservation;

/**
 * Verifies the generated config of a compile is left out of its lasting inputs,
 * and every other config stays in.
 *
 * The compiler reads that config and reports it. It is deleted after the
 * compile, so a generation that keeps it as an input is out of date at once.
 *
 * 1. Report the generated config as readable, malformed and contradictory, and
 *    delete it.
 * 2. Edit, delete and restore the project's config, and one in a folder whose name
 *    begins like the scratch folder.
 * 3. Report the project's own config in two contradictory ways.
 *
 * @evidence contracts/testing.md#behavioral-verification compilerGraphInputProofFailures judges the inputs of a generation over real files before and after removeCaptureScratch.
 * @evidence contracts/testing.md#independent-expectations Only the generated config lies in the scratch folder. The test edits one file at a time, so it knows the one input that has to fail.
 * @evidence contracts/testing.md#distinguishing-cases Three states of the generated config, an edit against a deletion and a restored file, a neighbor with the same prefix, and a contradiction inside against one outside the scratch.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. The envelope is written by the test, and no compiler runs.
 */
export async function test_the_scratch_config_of_a_compile_is_no_lasting_input(): Promise<void> {
  const original = "{}\n";
  const neighboring = '{"compilerOptions":{"strict":true}}\n';
  const edited = '{"compilerOptions":{"strict":false}}\n';
  const root = TestProject.physicalPath(
    TestProject.createProject({
      ".capture-scratch-neighbor/tsconfig.json": neighboring,
      "src/main.ts": "export {};\n",
      "tsconfig.json": original,
    }),
  );
  const scratch = path.join(root, ".capture-scratch");
  const generated = path.join(scratch, "tsconfig.json");
  const neighbor = path.join(
    root,
    ".capture-scratch-neighbor",
    "tsconfig.json",
  );
  const config = path.join(root, "tsconfig.json");
  const sha256 = (text: string): string =>
    createHash("sha256").update(text).digest("hex");
  const observed = (file: string, text: string): Observation => ({
    readFile: { ok: true, hash: sha256(text) },
    realpath: { ok: true, path: file },
  });
  /** Another spelling of a file, which the index joins with the first. */
  const respelled = (file: string): string =>
    path.dirname(file) + path.sep + "." + path.sep + path.basename(file);
  const generation = (
    graph: Omit<
      NonNullable<ITtscCompilerTransformation.ISuccess["graph"]>,
      "edges" | "globals"
    >,
  ): TtscCachedProjectTransform => ({
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(config),
    projectRoot: root,
    result: {
      type: "success",
      typescript: {},
      graph: { edges: {}, globals: [], ...graph },
    },
    scratchDirectory: scratch,
    tsconfig: config,
  });
  const wrapper = '{"extends":"../tsconfig.json"}\n';
  const ledger = new TestFailureLedger();
  for (const [name, observations, conflicts] of [
    ["a readable one", { [generated]: observed(generated, wrapper) }, false],
    [
      "a malformed one",
      { [generated]: { stat: "invalid-kind" } as unknown as Observation },
      true,
    ],
    [
      "a contradictory one",
      {
        [generated]: observed(generated, wrapper),
        [respelled(generated)]: {
          readFile: { ok: true, hash: "1".repeat(64) },
        },
      },
      true,
    ],
  ] as [string, Record<string, Observation>, boolean][])
    await ledger.rowAsync(name, async () => {
      fs.mkdirSync(scratch);
      fs.writeFileSync(generated, wrapper);
      const cached = generation({
        configs: [config, generated, neighbor],
        inputHashes: {
          [config]: sha256(original),
          [generated]: sha256(wrapper),
          [neighbor]: sha256(neighboring),
        },
        inputObservations: {
          [config]: observed(config, original),
          [neighbor]: observed(neighbor, neighboring),
          ...observations,
        },
        inputRealpaths: {
          [config]: config,
          [generated]: generated,
          [neighbor]: neighbor,
        },
      });
      const failures = () => compilerGraphInputProofFailures(cached).entries;
      const changed = (file: string) => [
        { domain: "graph", kind: "read-file-changed", path: file },
      ];
      try {
        assert.equal(
          envelopeGraphIndexes(
            envelopeDerivation(cached),
            cached,
          ).inputObservationConflicts.has(generated),
          conflicts,
          "the index keeps what was reported",
        );
        assert.deepEqual(failures(), [], "while it exists");
        await removeCaptureScratch(scratch);
        assert.equal(fs.existsSync(generated), false);
        assert.deepEqual(failures(), [], "after its deletion");

        fs.writeFileSync(config, edited);
        assert.deepEqual(failures(), changed(config));
        fs.unlinkSync(config);
        assert.deepEqual(failures(), changed(config));
        fs.writeFileSync(config, original);
        fs.writeFileSync(neighbor, edited);
        assert.deepEqual(failures(), changed(neighbor));
        fs.writeFileSync(neighbor, neighboring);
        assert.deepEqual(failures(), [], "after the restoration");
      } finally {
        fs.writeFileSync(config, original);
        fs.writeFileSync(neighbor, neighboring);
        fs.rmSync(scratch, { recursive: true, force: true });
      }
    });
  ledger.row("a contradictory config of the project", () =>
    assert.deepEqual(
      compilerGraphInputProofFailures(
        generation({
          configs: [config],
          inputObservations: {
            [config]: observed(config, original),
            [respelled(config)]: {
              readFile: { ok: true, hash: "1".repeat(64) },
            },
          },
        }),
      ).entries,
      [
        {
          domain: "graph",
          kind: "proof-conflict",
          detail: "conflicting-observation",
          path: config,
        },
      ],
    ),
  );
  ledger.row("the address of a missing file", () => {
    const missing = path.join(root, "missing.json");
    assert.throws(() => fs.realpathSync.native(missing), { code: "ENOENT" });
    assert.deepEqual(
      compilerInputRealpathObservation(missing, DEFAULT_FILESYSTEM_OPERATIONS),
      { ok: true, path: missing },
      "the compiler answers with the name it was asked by",
    );
  });
  ledger.throwIfFailed("the configs of a compile");
}
