import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeGraphIndexes";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { evidencedWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/evidencedWatchInput";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a file that a module resolution only asked for is replayed by that
 * question, and never by reading it.
 *
 * A resolution tries many names. Reading each one on every delivery costs a
 * project its cache, and an older proof that says something else than the
 * observation must not pass for it.
 *
 * 1. Replay one name that exists and one that does not, as their existence alone,
 *    and assert the captured snapshot and the evidence for a host.
 * 2. Let the watch be refused, and assert each replay still looks at the names,
 *    and sees one appear and go.
 * 3. Give the existing name an older proof that contradicts the observation, and
 *    one that the observation cannot express.
 *
 * @evidence contracts/testing.md#behavioral-verification The replay, the snapshot and the evidence run over real files through a view that counts looks and reads.
 * @evidence contracts/testing.md#independent-expectations The test wrote one name and left out the other. The compiler asked for existence, so no read is due, and one recorded read is due once.
 * @evidence contracts/testing.md#distinguishing-cases A present against an absent name, a refused watch, an appearance and its end, and an older proof that conflicts against one that cannot be derived.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. No compiler and no native watch run; the choice of the coordinator is owned by test_an_absent_candidate_is_replayed_without_a_watch.
 */
export async function test_a_candidate_is_replayed_by_its_own_predicates(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export {};\n",
      "node_modules/dep0/index.ts": "export const candidate = 1;\n",
      "tsconfig.json": "{}\n",
    }),
  );
  const names = ["node_modules/dep0/index.ts", "node_modules/dep1/index.ts"];
  const [present, absent] = names.map((name) =>
    path.join(root, ...name.split("/")),
  ) as [string, string];
  const main = path.join(root, "src", "main.ts");
  const digest = (file: string): string =>
    createHash("sha256").update(fs.readFileSync(file)).digest("hex");

  /** A kept generation that records `observation` for the present name. */
  const generation = (
    observation: ITtscCompilerTransformation.IInputObservation,
    legacy: { hash: string } | { failure: "content-unavailable" },
  ) => {
    const counts = { probes: 0, reads: 0 };
    const filesystem = {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      readFile: (location: string) => {
        if (location === present || location === absent) counts.reads++;
        return DEFAULT_FILESYSTEM_OPERATIONS.readFile(location);
      },
      stat: (location: string) => {
        if (location === present || location === absent) counts.probes++;
        return DEFAULT_FILESYSTEM_OPERATIONS.stat(location);
      },
      watch: () => {
        throw Object.assign(new Error("no watch is left"), { code: "ENOSPC" });
      },
    };
    const proven = "hash" in legacy;
    const result: ITtscCompilerTransformation.ISuccess = {
      type: "success",
      typescript: { "src/main.ts": "export {};\n" },
      graph: {
        edges: { "src/main.ts": [] },
        globals: [],
        configs: [],
        candidates: { "src/main.ts": names },
        inputObservations: {
          [names[0]!]: observation,
          [names[1]!]: { fileExists: false },
        },
        inputHashes: {
          "src/main.ts": digest(main),
          ...(proven ? { [names[0]!]: legacy.hash } : {}),
        },
        inputRealpaths: {
          "src/main.ts": main,
          ...(proven ? { [names[0]!]: present } : {}),
        },
        ...(proven
          ? {}
          : { inputProofFailures: { [names[0]!]: legacy.failure } }),
      },
    };
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    const tsconfig = path.join(root, "tsconfig.json");
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy: readProjectMembershipPolicy(tsconfig),
      projectRoot: root,
      result,
      tsconfig,
    };
    return { cached, counts, filesystem };
  };
  const ledger = new TestFailureLedger();

  await ledger.rowAsync("existence alone", async () => {
    const { cached, counts, filesystem } = generation(
      { fileExists: true },
      { failure: "content-unavailable" },
    );
    const failures = () => compilerGraphInputProofFailures(cached).entries;
    const state = envelopeDerivation(cached);
    assert.equal(
      envelopeGraphIndexes(state, cached).inputProofFailures.has(present),
      false,
      "the older form may lack what the observation has",
    );
    assert.deepEqual(failures(), []);

    const external = captureExternalInputSnapshot(
      cached,
      [present, absent],
      undefined,
    );
    assert.equal(external.complete, true);
    assert.deepEqual(external.failures.entries, []);
    assert.deepEqual(external.observations, {
      [present]: { fileExists: true },
      [absent]: { fileExists: false },
    });
    cached.externalInputObservations = external.observations;
    const { evidence, file } = evidencedWatchInput(
      cached,
      state,
      absent,
      (input) => input,
    );
    assert.equal(file, absent);
    assert.equal(evidence!.missing, true);
    assert.equal(evidence!.unavailable, "not-file");
    assert.deepEqual(evidence!.state, {
      codec: "predicates",
      observation: { fileExists: false },
    });

    const tracker = await createHostInputMutationTracker(
      [present, absent],
      filesystem,
      new Set([present, absent]),
      "rename",
      root,
    );
    try {
      assert.equal(tracker.failed, true, "nothing is watched");
      for (const delivery of ["first", "second", "third"]) {
        counts.probes = 0;
        assert.deepEqual(failures(), [], delivery);
        assert.ok(counts.probes > 0, `the ${delivery} replay looks again`);
      }
      TestProject.writeFiles(path.dirname(absent), {
        "index.ts": "export {};\n",
        // A name of its own answers the folder's case policy without a process.
        "kept.txt": "",
      });
      assert.deepEqual(failures(), [
        { domain: "graph", kind: "file-exists-changed", path: absent },
      ]);
      fs.rmSync(absent);
      assert.deepEqual(failures(), []);
      assert.equal(counts.reads, 0, "existence needs no content");
    } finally {
      fs.rmSync(absent, { force: true });
      tracker.close();
    }
  });

  const content = digest(present);
  for (const [name, observation, hash, detail, reads] of [
    [
      "an older proof with another content",
      {
        fileExists: true,
        stat: "file",
        readFile: { ok: true, hash: content },
        realpath: { ok: true, path: present },
      },
      "0".repeat(64),
      undefined,
      1,
    ],
    [
      "an older proof of what was never read",
      { fileExists: true },
      content,
      "content-unavailable",
      0,
    ],
  ] as const)
    ledger.row(name, () => {
      const { cached, counts } = generation(observation, { hash });
      envelopeGraphIndexes(envelopeDerivation(cached), cached);
      const failures = compilerGraphInputProofFailures(cached);
      assert.deepEqual(failures.entries, [
        { domain: "graph", kind: "proof-conflict", path: present, detail },
      ]);
      assert.equal(failures.omitted, 0);
      assert.equal(counts.reads, reads, "only a recorded read is repeated");
    });
  ledger.throwIfFailed("the replay of a resolution candidate");
}
