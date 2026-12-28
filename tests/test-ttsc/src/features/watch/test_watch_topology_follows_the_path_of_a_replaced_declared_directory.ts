import assert from "node:assert/strict";
import path from "node:path";

import { deliverWatchEvent } from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredTopology } from "../../internal/AuthoredTopology";

/**
 * Verifies a declared input is followed by its path when another directory takes
 * the place of the one that held it.
 *
 * A generator often writes a new directory and renames it over the old one. A
 * watch that stays with the old one hears edits that nobody declared.
 *
 * 1. Prepare a second directory of a declared file, which tells nothing. Rename
 *    the first one away and the second one into its place: that is told, and so
 *    is the next edit of the file.
 * 2. Edit the file in the directory that was renamed away: nothing is told.
 * 3. Rename the directory of a declared glob away, which is told, and create a
 *    match in a new one.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology hears real renames through recorded watches, and the case reads what it reports.
 * @evidence contracts/testing.md#independent-expectations Only the declared path decides, and the unit knows which directory stands there after each rename.
 * @evidence contracts/testing.md#distinguishing-cases The same file name is edited under the declared path and under the former directory. A file is declared by its name and by a glob.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the file events and owns its folders. No compiler and no watcher of the system starts.
 */
export async function test_watch_topology_follows_the_path_of_a_replaced_declared_directory(): Promise<void> {
  const ledger = new TestFailureLedger();
  /** Watch a fresh project, and give the case its paths. */
  const row = (
    name: string,
    body: (
      watch: AuthoredTopology,
      at: (relative: string) => string,
      rename: (from: string, to: string) => Promise<void>,
    ) => Promise<void>,
  ): Promise<void> =>
    ledger.rowAsync(name, async () => {
      const root = TestProject.physicalPath(
        TestProject.createProject({
          "src/main.ts": "export const value = 1;\n",
          "tsconfig.json": JSON.stringify({ files: ["src/main.ts"] }),
        }),
      );
      const at = (relative: string): string =>
        path.join(root, ...relative.split("/"));
      const watch = new AuthoredTopology(root, () => [at("src/main.ts")]);
      try {
        watch.topology.refresh(false);
        await body(watch, at, async (from, to) => {
          await TestProject.rename(at(from), at(to));
          deliverWatchEvent(watch.watchers, at(from), "rename");
          deliverWatchEvent(watch.watchers, at(to), "rename");
        });
        assert.deepEqual(
          watch.changes.filter((change) => change.kind !== "project"),
          [],
        );
        assert.equal(watch.topologyChanges, 0);
      } finally {
        watch.close();
      }
    });
  /** Whether the watch tells of a rename. */
  const tells = async (
    watch: AuthoredTopology,
    rename: () => Promise<void>,
  ): Promise<void> => {
    const before = watch.changes.length;
    await rename();
    await watch.topology.whenIdle();
    assert.ok(watch.changes.length > before, "the rename was not told");
  };

  await row("the directory of a declared file", async (watch, at, rename) => {
    watch.declare([at("docs/nested/missing.md")]);
    await watch.editInput(at("docs/nested/missing.md"), "declared\n");
    assert.deepEqual(
      await watch.edit(at("docs-new/nested/missing.md"), "replacement\n"),
      [],
      "nobody declared the second directory",
    );
    await tells(watch, async () => {
      await rename("docs", "docs-old");
      await rename("docs-new", "docs");
    });
    await watch.editInput(at("docs/nested/missing.md"), "replacement edit\n");
    assert.deepEqual(
      await watch.edit(at("docs-old/nested/missing.md"), "orphaned\n"),
      [],
      "the directory that was renamed away is no longer declared",
    );
  });
  await row("the directory of a declared glob", async (watch, at, rename) => {
    watch.declare([], [at("api/**/*.json")]);
    await watch.editInput(at("api/v1/openapi.json"), "{}\n");
    await tells(watch, () => rename("api", "api-old"));
    await watch.editInput(at("api/v1/replacement.json"), "{}\n");
  });
  ledger.throwIfFailed("a declared path lost its input");
}
