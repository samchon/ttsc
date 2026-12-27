import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { mergeGraphInputObservations } from "../../../../../packages/unplugin/src/core/transform/envelope/mergeGraphInputObservations";
import { normalizeGraphInputObservation } from "../../../../../packages/unplugin/src/core/transform/envelope/normalizeGraphInputObservation";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { graphInputObservationFailures } from "../../../../../packages/unplugin/src/core/transform/inputs/graphInputObservationFailures";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaseline";
import { watchInputEvidenceMatchesBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesBaseline";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies graph and watch replay retain links when a walk owns names (#3551).
 *
 * 1. Normalize complete and projected observations of two ordinary children.
 * 2. Contrast unknown links with a known empty set and reject invalid links.
 * 3. Replace one directory with a junction and replay both observations.
 *
 * @evidence contracts/testing.md#behavioral-verification The graph normalizer, merge, native replay and watch baseline comparison read actual compiler predicates and filesystem state.
 * @evidence contracts/testing.md#independent-expectations Two authored names never change. Only a becomes a link, so the earlier empty link set must fail.
 * @evidence contracts/testing.md#distinguishing-cases Both full listings and independently retained link predicates are checked before and after the change. A new matching link set succeeds.
 * @evidence contracts/testing.md#execution-ownership The test owns one temporary directory and one junction. No bundler, compiler or worker is launched.
 */
export function test_graph_input_observation_tracks_directory_links(): void {
  const root = TestProject.tmpdir("ttsc-graph-links-");
  const a = path.join(root, "a");
  const b = path.join(root, "b");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  const accessibleEntries = { directories: ["a", "b"], files: [] };
  const full = { accessibleEntries, directoryLinks: [] };
  const normalized = normalizeGraphInputObservation(full);
  assert.deepEqual(
    normalized,
    full,
    "graph normalization discarded a known empty directory link set",
  );
  assert.ok(normalized);
  assert.equal(
    mergeGraphInputObservations(normalized, { accessibleEntries }),
    undefined,
  );
  for (const directoryLinks of [["c"], ["b", "a"], new Array(1)])
    assert.equal(
      normalizeGraphInputObservation({ accessibleEntries, directoryLinks }),
      undefined,
    );
  const compare = (value: unknown, same: boolean) => {
    const observation = normalizeGraphInputObservation(value);
    assert.ok(observation);
    const baseline = captureWatchInputBaseline(root, undefined, {
      accessibleEntries: true,
    });
    assert.ok(baseline);
    assert.equal(
      watchInputEvidenceMatchesBaseline(
        {
          identity: baseline.identity,
          missing: false,
          state: { codec: "predicates", observation },
        },
        baseline,
      ),
      same,
    );
    assert.deepEqual(
      graphInputObservationFailures(
        root,
        observation,
        DEFAULT_FILESYSTEM_OPERATIONS,
        createHostPathIdentityContext(),
      ),
      same ? [] : ["accessible-entries-changed"],
    );
  };
  const projected = { directoryExists: true, directoryLinks: [] };
  compare(full, true);
  compare(projected, true);
  fs.rmdirSync(a);
  fs.symlinkSync(b, a, "junction");
  compare(full, false);
  compare(projected, false);
  compare({ accessibleEntries, directoryLinks: ["a"] }, true);
}
