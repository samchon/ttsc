import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch of a source named on the command line hears the files that
 * source imports.
 *
 * Such a source is emitted by building its project, whose Program follows the
 * imports. A watch of the named file alone would miss an edit of an import.
 *
 * 1. Open the watch of one source whose project imports another file. Without a
 *    report the compiler is asked once, for the selected project.
 * 2. Open it again and let the first build report the membership: the compiler is
 *    not asked.
 * 3. Edit the import in both, and the source in the first: each edit is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology selects the project of a positional source and reports edits delivered through recorded watches.
 * @evidence contracts/testing.md#independent-expectations The authored membership names the import, and the literal changes follow from the edits that the unit makes.
 * @evidence contracts/testing.md#distinguishing-cases The import is no operand, so a watch of the operands fails. The two rows separate the membership that is asked for from the one that a build reports.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project and recorded watches. The listing is supplied, so no compiler and no native watch starts.
 */
export async function test_watch_topology_follows_the_imports_of_a_positional_source(): Promise<void> {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-positional-import-"),
  );
  const source = path.join(root, "entry.ts");
  const imported = path.join(root, "lib", "imported.ts");
  const config = path.join(root, "tsconfig.json");
  fs.mkdirSync(path.dirname(imported), { recursive: true });
  fs.writeFileSync(
    source,
    'import { value } from "./lib/imported";\nexport const copy = value;\n',
  );
  fs.writeFileSync(imported, "export const value = 1;\n");
  fs.writeFileSync(
    config,
    JSON.stringify({ compilerOptions: { noEmit: true }, files: ["entry.ts"] }),
  );

  /** The projects the opening asked about, and what the edits changed. */
  const watch = async (
    start: (topology: WatchTopology) => void,
    edits: readonly string[],
  ): Promise<{ asked: string[]; changes: WatchInputChange[] }> => {
    const asked: string[] = [];
    let opening: string[] = [];
    const changes: WatchInputChange[] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      { cwd: root, files: [source], tsconfig: config },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => {
          throw new Error("unchanged positional topology notified");
        },
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      (project) => {
        asked.push(project.path);
        return [source, imported];
      },
    );
    try {
      start(topology);
      await topology.whenIdle();
      opening = [...asked];
      assert.deepEqual(changes, [], "nothing was edited yet");
      for (const file of edits) {
        fs.appendFileSync(file, "// edited\n");
        deliverWatchEvent(recorder.watchers, file, "change");
        await topology.whenIdle();
      }
    } finally {
      topology.close();
    }
    assert.ok(recorder.watchers.every((watcher) => !watcher.active));
    return { asked: opening, changes };
  };

  await ledger.rowAsync("a membership that is asked for", async () =>
    assert.deepEqual(
      await watch((topology) => topology.refresh(false), [source, imported]),
      {
        asked: [config],
        changes: [
          { kind: "compiler", path: source },
          { kind: "compiler", path: imported },
        ],
      },
    ),
  );
  await ledger.rowAsync("a membership that the first build reports", async () =>
    assert.deepEqual(
      await watch(
        (topology) => {
          topology.refresh(false, undefined, "reportFollows");
          // A build that began after the last write read every file.
          topology.refresh(
            true,
            [source, imported],
            undefined,
            Date.now() + 5_000,
          );
        },
        [imported],
      ),
      { asked: [], changes: [{ kind: "compiler", path: imported }] },
    ),
  );
  ledger.throwIfFailed("an import of a positional source was not followed");
}
