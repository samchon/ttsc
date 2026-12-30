import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies a loss that repeats is told once, unless it reaches more than the
 * one that was told before it.
 *
 * Each loss is a line for the user, and it also decides what the next build
 * reads. After the loss of a source folder that is every source. After the loss
 * of a plugin's folder it is the selected plugins too, and a build that never
 * hears of it would go on with the former ones (samchon/ttsc#3803).
 *
 * 1. Watch one folder as a source folder and as the source of a plugin. End the
 *    first watch and then the second one, with the same error. Both are told,
 *    and the second one asks for a new selection.
 * 2. End both again after they were opened. Nothing is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology opens both watches of a real folder, hears their ends and tells what a launcher would hear.
 * @evidence contracts/testing.md#independent-expectations The case ends each watch itself. A folder of sources selects no plugin and a plugin's folder does, so the answers follow from what each watch is for.
 * @evidence contracts/testing.md#distinguishing-cases The place and the error are equal. A topology that compares only these hides the second loss, and one that compares nothing repeats both.
 * @evidence contracts/testing.md#execution-ownership One in-process topology over a test-owned folder with authored watches. The pause before a later attempt never ends, and no process starts.
 */
export async function test_a_stronger_watch_loss_is_told_after_a_weaker_one(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-loss-"));
  const source = path.join(root, "src");
  const main = path.join(source, "main.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  TestProject.writeFiles(root, {
    "src/main.ts": "export {};\n",
    "tsconfig.json": '{"files":["src/main.ts"]}',
  });

  const told: [location: string, reload: true | undefined][] = [];
  const backend = authorDirectoryWatches();
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, _error, reload) => told.push([location, reload]),
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    backend.open,
    recordWatchers(watchDirectoryThroughFsWatch).openFileWatch,
    fs.readdirSync,
    () => [main],
    undefined,
    undefined,
    async () => [main],
    async () => ({ files: [], places: [] }),
    { platform: "linux", streams: () => false },
    () => () => undefined,
  );
  /** End the watches of the folder in the order they were opened. */
  const end = (): void => {
    const watches = backend.watches.filter(
      ({ active, location }) => active && location === source,
    );
    assert.equal(watches.length, 2, "one watch for each purpose");
    for (const watch of watches) watch.fail(new Error("ended"));
  };
  try {
    topology.refresh(false, [main], undefined, Number.MAX_SAFE_INTEGER);
    await topology.whenIdle();
    topology.setExtraInputs([source]);
    await topology.whenIdle();
    assert.deepEqual(told, []);

    // 1.
    end();
    assert.deepEqual(told.splice(0), [
      [source, undefined],
      [source, true],
    ]);

    // 2.
    await topology.whenIdle();
    end();
    await topology.whenIdle();
    assert.deepEqual(told, [], "a loss is told again");
  } finally {
    topology.close();
  }
}
