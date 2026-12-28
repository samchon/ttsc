import assert from "node:assert/strict";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies an input that the plugins no longer declare is not told any more,
 * while the one declared in its place is.
 *
 * Each build declares its inputs anew. A former one that stays would build
 * again for a file that no rule reads.
 *
 * 1. Declare a file and edit it: it is told.
 * 2. Declare another file beside it: an edit of the former tells nothing, and one
 *    of the new file is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology takes both declarations, and the case reads what it reports for each file.
 * @evidence contracts/testing.md#independent-expectations Only the last declaration counts, and the case writes it.
 * @evidence contracts/testing.md#distinguishing-cases The former file is told before the change and quiet after it, in the directory that the new file keeps watched.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the file events and owns its folder. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_lets_go_of_a_declaration_that_left(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/main.ts": "export const value = 1;\n",
      "tsconfig.json": JSON.stringify({ files: ["src/main.ts"] }),
    }),
  );
  const source = path.join(root, "src", "main.ts");
  const former = path.join(root, "docs", "nested", "missing.md");
  const next = path.join(root, "docs", "nested", "next.md");
  const watch = new AuthoredTopology(root, () => [source]);
  try {
    watch.topology.refresh(false);
    watch.declare([former]);
    await watch.editInput(former, "declared\n");
    watch.declare([next]);
    assert.deepEqual(await watch.edit(former, "removed\n"), []);
    await watch.editInput(next, "next\n");

    assert.deepEqual(
      watch.changes.filter((change) => change.kind !== "project"),
      [],
    );
    assert.equal(watch.topologyChanges, 0);
  } finally {
    watch.close();
  }
}
