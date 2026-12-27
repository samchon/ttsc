import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { UnresolvedImportWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies repeated races during resolution leave the manifest watched
 * (samchon/ttsc#3561).
 *
 * 1. Answer the same question twice with one manifest changed during the read.
 *    Expect one build and one subscription.
 * 2. Deliver an unchanged event, then rewrite the manifest and deliver two
 *    events. Only the rewrite requests another build.
 * 3. Replace the manifest in the answer, then bring the original back. Both
 *    races count, and an empty report retires the watch.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch consumes authored compiler reports and directory events over two real manifests.
 * @evidence contracts/testing.md#independent-expectations The case controls each rewrite and counts builds and active subscriptions separately.
 * @evidence contracts/testing.md#distinguishing-cases Consecutive reports of one race, an unchanged event, a later edit and a returning subject distinguish deduplication from dropping a subscription.
 * @evidence contracts/testing.md#execution-ownership One in-process owner uses a test directory and an authored backend.
 */
export async function test_unresolved_import_watch_keeps_raced_manifests(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-races-"));
  const first = path.join(root, "package.json");
  const second = path.join(root, "other", "package.json");
  fs.mkdirSync(path.dirname(second));
  fs.writeFileSync(first, "{}");
  fs.writeFileSync(second, "{}");
  const backend = authorDirectoryWatches();
  const active = () => backend.watches.filter((watch) => watch.active);
  const builds: (string | undefined)[] = [];
  let manifest = first;
  let questions = 0;
  const watch = new UnresolvedImportWatch({
    hears: () => () => false,
    holds: () => false,
    inspect: () => ({ directories: [], holds: false }),
    locate: async () => {
      ++questions;
      return {
        files: [],
        places: [
          {
            kind: "manifest",
            path: manifest,
            stamp: "changed while it was read",
          },
        ],
      };
    },
    onAppear: (location) => builds.push(location),
    onError: (error) => {
      throw error;
    },
    openDirectoryWatch: backend.open,
  });
  const follow = async (): Promise<void> => {
    watch.follow("same imports");
    await watch.pending;
  };
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  try {
    await follow();
    await follow();
    assert.equal(questions, 2);
    assert.deepEqual(builds, [first]);
    assert.equal(active().length, 1, "lost the raced manifest watch");
    const { listener } = active()[0]!;
    listener("change", "package.json");
    await turn();
    assert.deepEqual(builds, [first]);
    fs.writeFileSync(first, '{"main":"changed.js"}');
    listener("change", "package.json");
    listener("change", "package.json");
    await turn();
    assert.deepEqual(builds, [first, first]);
    manifest = second;
    await follow();
    manifest = first;
    await follow();
    assert.deepEqual(builds, [first, first, second, first]);
    assert.equal(active().length, 1);
    watch.follow("");
    assert.equal(active().length, 0);
  } finally {
    watch.close();
  }
}
