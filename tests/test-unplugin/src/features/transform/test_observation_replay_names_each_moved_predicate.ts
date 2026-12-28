import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { graphInputObservationFailures } from "../../../../../packages/unplugin/src/core/transform/inputs/graphInputObservationFailures";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the replay of an observation names each predicate that no longer
 * holds, and nothing else.
 *
 * A compiler decision rests on the predicates it asked, such as whether a file
 * exists. The kind of the failure tells which decision has to be made again.
 *
 * 1. Replay every predicate that holds for one file and require no failure.
 * 2. Replay each contradicted predicate alone and compare its name.
 * 3. Take the file away between two reads and require a changed read.
 *
 * @evidence contracts/testing.md#behavioral-verification graphInputObservationFailures replays authored observations on a real file and a real directory.
 * @evidence contracts/testing.md#independent-expectations The unit writes the file and computes its digests, which decides every predicate.
 * @evidence contracts/testing.md#distinguishing-cases Each contradicted predicate stands next to the true one in the first row and changes nothing but its value.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. Only the last row supplies a file operation, because no caller can remove a file between two reads.
 */
export function test_observation_replay_names_each_moved_predicate(): void {
  type Observation = ITtscCompilerTransformation.IInputObservation;
  const ledger = new TestFailureLedger();
  const text = '{"name":"unit"}\n';
  const root = TestProject.physicalPath(
    TestProject.createProject({ "package.json": text }),
  );
  const file = path.join(root, "package.json");
  const digest = createHash("sha256").update(text).digest("hex");
  const other = "0".repeat(64);
  const native = (
    value: string,
  ): NonNullable<Observation["nativePredicates"]> => [
    {
      version: 1,
      kind: "file",
      digest: value,
      identityStable: true,
      realpath: file,
      scope: "watch",
    },
  ];
  const replay = (
    location: string,
    observation: Observation,
    filesystem = DEFAULT_FILESYSTEM_OPERATIONS,
  ): string[] =>
    graphInputObservationFailures(
      location,
      observation,
      filesystem,
      createHostPathIdentityContext(filesystem),
    );

  ledger.row("every predicate of the file holds", () =>
    assert.deepEqual(
      replay(file, {
        nativePredicates: native(digest),
        fileExists: true,
        directoryExists: false,
        stat: "file",
        readFile: { ok: true, hash: digest },
        realpath: { ok: true, path: file },
      }),
      [],
    ),
  );
  ledger.row("the listing of the directory holds", () =>
    assert.deepEqual(
      replay(root, {
        accessibleEntries: { directories: [], files: ["package.json"] },
        directoryLinks: [],
      }),
      [],
    ),
  );
  const moved: [string, Observation, string][] = [
    [file, { nativePredicates: native(other) }, "native-file-changed"],
    [file, { fileExists: false }, "file-exists-changed"],
    [file, { directoryExists: true }, "directory-exists-changed"],
    [file, { stat: "missing" }, "stat-changed"],
    [file, { readFile: { ok: true, hash: other } }, "read-file-changed"],
    [file, { readFile: { ok: false } }, "read-file-changed"],
    [file, { realpath: { ok: true, path: root } }, "realpath-changed"],
    [file, { realpath: { ok: false } }, "realpath-changed"],
    [
      root,
      { accessibleEntries: { directories: [], files: [] } },
      "accessible-entries-changed",
    ],
    [root, { directoryLinks: ["linked"] }, "accessible-entries-changed"],
  ];
  for (const [location, observation, kind] of moved)
    ledger.row(JSON.stringify(observation), () =>
      assert.deepEqual(replay(location, observation), [kind]),
    );
  ledger.row("the manifest is gone before its members are compared", () => {
    let reads = 0;
    assert.deepEqual(
      replay(
        file,
        { readFile: { ok: true, hash: other, manifestProjection: "{}" } },
        {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          readFile: (location) => {
            if (++reads !== 1)
              throw Object.assign(new Error("gone"), { code: "ENOENT" });
            return fs.readFileSync(location);
          },
        },
      ),
      ["read-file-changed"],
    );
    assert.equal(reads, 2);
  });
  ledger.throwIfFailed("a replayed predicate was named wrongly");
}
