import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  prepareSnapshot,
} from "../../../../../packages/metro/src/core/fingerprint";
import { TestProject } from "../../../../utils/src/TestProject";
import { createBareProject } from "../../internal/metro-cache";

/**
 * Verifies the input lists of an older snapshot leave the disk at the first
 * start and cost the starts after it nothing.
 *
 * Earlier versions recorded every input of every module. No key reads them any
 * more, but each start parsed, sorted and wrote them again, for as long as the
 * checkout lived.
 *
 * 1. Put a complete version 7 document in the place of the main snapshot, a worker
 *    file and a recovery document, one after another.
 * 2. Start, and require a snapshot directory in which no document names an input,
 *    with one main document of the present fields and a new epoch.
 * 3. Start again, and require the same document and one key for both runs.
 *
 * @evidence contracts/testing.md#behavioral-verification The real preparation and key run over a real project; every document left on disk is read back.
 * @evidence contracts/testing.md#independent-expectations The older document is spelled out as version 0.41.2 wrote it, and the present fields are authored from the documented format.
 * @evidence contracts/testing.md#distinguishing-cases Each of the three places that a start merges holds the older document once. A second start separates a replacement from a rotation at every start.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the project. No Metro process or compiler starts.
 */
export function test_snapshot_of_an_older_format_is_replaced_by_an_empty_one(): void {
  const root = createBareProject();
  const metro = path.join(root, "node_modules/.cache/ttsc/metro");
  const directory = path.join(metro, "snapshot");
  const main = path.join(directory, "graph-inputs.json");
  const input = path.join(TestProject.tmpdir("metro-older-"), "recorded.d.ts");
  const older = {
    accessibleEntries: [input],
    environment: ["RECORDED"],
    files: [input],
    nativePredicates: { [input]: ["file"] },
    projects: [],
    tainted: false,
    trees: [input],
    version: 7,
    volatile: false,
  };
  const olderId = "0".repeat(32);
  const documents = () =>
    [metro, directory].flatMap((parent) =>
      fs
        .readdirSync(parent)
        .filter((name) => name.endsWith(".json"))
        .map((name) => fs.readFileSync(path.join(parent, name), "utf8")),
    );
  const read = () => JSON.parse(fs.readFileSync(main, "utf8"));
  const key = () => computeProjectFingerprint({ projectRoot: root });

  prepareSnapshot(root);
  for (const [place, file, id] of [
    ["main", main, olderId],
    ["worker", path.join(directory, "graph-inputs.worker-a.json"), undefined],
    ["recovery", path.join(metro, "unhealthy-a.json"), undefined],
  ] as const) {
    const before = id ?? read().id;
    fs.writeFileSync(file, JSON.stringify({ ...older, id }));

    prepareSnapshot(root);
    assert.deepEqual(
      documents().filter((text) => text.includes("recorded.d.ts")),
      [],
      `an input list of an older version leaves the disk: ${place}`,
    );
    const replaced = read();
    assert.deepEqual(Object.keys(replaced).sort(), [
      "id",
      "projects",
      "version",
    ]);
    assert.deepEqual(replaced.projects, []);
    assert.notEqual(replaced.id, before, place);

    const first = key();
    assert.match(first, /^[a-f0-9]{64}$/, place);
    prepareSnapshot(root);
    assert.deepEqual(read(), replaced, `${place}: replaced once`);
    assert.equal(key(), first, place);
  }
}
