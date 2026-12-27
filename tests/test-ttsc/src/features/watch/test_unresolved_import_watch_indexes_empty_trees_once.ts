import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { UnresolvedImportPlace } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { UnresolvedImportWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies empty trees share a directory index (samchon/ttsc#3561).
 *
 * 1. Supply one missing file beside many empty trees. Count accesses to that file
 *    during registration and an equal report.
 * 2. Mark one child as occupied. Its arrival requests exactly one build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch checks existing directories and a counted file path during installation, reuse and arrival.
 * @evidence contracts/testing.md#independent-expectations Each pass can visit the file a bounded number of times regardless of the number of unrelated trees.
 * @evidence contracts/testing.md#distinguishing-cases Each tree has a child, forcing membership checks. Only the last child gains a file.
 * @evidence contracts/testing.md#execution-ownership One in-process owner uses temporary folders and an authored topology.
 */
export async function test_unresolved_import_watch_indexes_empty_trees_once(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-empty-"));
  const trees = Array.from({ length: 64 }, (_, index) =>
    path.join(root, String(index)),
  );
  for (const tree of trees)
    fs.mkdirSync(path.join(tree, "child"), { recursive: true });
  let reads = 0;
  const places: UnresolvedImportPlace[] = [
    {
      kind: "file",
      get path() {
        ++reads;
        return path.join(root, "missing.ts");
      },
    },
    ...trees.map((tree) => ({ kind: "directory" as const, path: tree })),
  ];
  let occupied: string | undefined;
  const arrivals: string[][] = [];
  const watch = new UnresolvedImportWatch({
    hears: () => () => true,
    holds: () => false,
    inspect: (directory) => ({
      directories:
        path.basename(directory) === "child"
          ? [directory]
          : [directory, path.join(directory, "child")],
      holds: directory === occupied,
    }),
    locate: async () => ({ files: [], places }),
    onAppear: (_, arrived) => arrivals.push([...arrived]),
    onError: (error) => {
      throw error;
    },
    openDirectoryWatch: authorDirectoryWatches().open,
  });
  try {
    watch.follow("missing");
    await watch.pending;
    assert.ok(reads <= 16, "registration revisited all places per tree");
    reads = 0;
    watch.follow("missing");
    assert.ok(reads <= 4, "equal report revisited all places per tree");
    assert.deepEqual(arrivals, []);
    occupied = path.join(trees.at(-1)!, "child");
    watch.settleArrivals(() => false);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(arrivals, [[occupied]]);
  } finally {
    watch.close();
  }
}
