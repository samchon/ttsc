import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PendingResidentCheckWatchChanges } from "../../../../../packages/ttsc/src/launcher/internal/PendingResidentCheckWatchChanges";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a place that is lost again after the watch had it back is told again
 * (samchon/ttsc#3979).
 *
 * While a closed watch is tried again, one loss is told once. A refresh without
 * a build can open the watch and end the loss for the launcher. The second loss
 * of the place then counted as told, and the next batch claimed to name every
 * change.
 *
 * 1. End the watch of the sources, and refuse it twice: at once and after the
 *    first pause. The loss is told, and the second refusal is not.
 * 2. Accept it and refresh without a build. Every watch stands, so the loss ends
 *    with one whole load.
 * 3. End the watch with the same error. The loss is told, and the next batch
 *    claims nothing again.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology loses and regains one place, and the actual accumulator answers what the next build is told.
 * @evidence contracts/testing.md#independent-expectations The case ends, refuses and accepts the watch itself, so it knows when an edit could go unheard.
 * @evidence contracts/testing.md#distinguishing-cases The refusal after the pause repeats a loss that still stands, and the last end begins a new one. Both carry a text that was told before.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary project, recorded watches and a supplied pause. It starts no compiler, thread or process.
 */
export async function test_a_place_lost_after_a_regained_coverage_is_told_again(): Promise<void> {
  const cwd = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-regained-"),
  );
  const main = path.join(cwd, "src", "main.ts");
  TestProject.writeFiles(cwd, {
    "src/main.ts": "export {};\n",
    "tsconfig.json": '{"files":["src/main.ts"]}',
  });

  const pending = new PendingResidentCheckWatchChanges();
  const told: string[] = [];
  let refusing = false;
  let end: ((error: Error) => void) | undefined;
  let pause: (() => void) | undefined;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd,
      files: [],
      projectRoot: cwd,
      tsconfig: path.join(cwd, "tsconfig.json"),
    },
    {
      onError: (_location, error, reload) => {
        told.push((error as Error).message);
        pending.lose(reload);
      },
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    (location, recursive, listener) => {
      const mine = location === path.dirname(main);
      if (mine && refusing) throw new Error("refused");
      const watcher = recorder.openDirectoryWatch(
        location,
        recursive,
        listener,
      );
      return {
        close: () => watcher.close(),
        on: (_event, report) => {
          if (mine) end = report;
        },
      };
    },
    recorder.openFileWatch,
    fs.readdirSync,
    () => [main],
    undefined,
    undefined,
    async () => [main],
    async () => ({ files: [], places: [] }),
    { platform: "linux", streams: () => false },
    (elapsed) => {
      pause = elapsed;
      return () => {
        pause = undefined;
      };
    },
  );
  const lose = async (): Promise<string[]> => {
    end!(new Error("ended"));
    await topology.whenIdle();
    return told.splice(0).sort();
  };
  /** Refresh without a build, and pass the answer on as the worker does. */
  const refresh = async (): Promise<void> => {
    topology.refresh(false);
    if (topology.covered) pending.regain();
    await topology.whenIdle();
  };
  /** What a build is told after one edit. */
  const edited = () => {
    pending.push({ kind: "compiler", path: main });
    return pending.take();
  };
  const everything = { changed: [main], invalidate: true };
  const ordinary = { changed: [main], complete: true };
  try {
    await refresh();
    assert.deepEqual(edited(), ordinary);

    // 1.
    refusing = true;
    assert.deepEqual(await lose(), ["ended", "refused"]);
    pause!();
    await topology.whenIdle();
    assert.deepEqual(told, [], "a loss that still stands was told again");
    assert.deepEqual(edited(), everything);

    // 2.
    refusing = false;
    await refresh();
    assert.deepEqual(edited(), everything);
    assert.deepEqual(edited(), ordinary, "the loss never ended");

    // 3.
    assert.deepEqual(await lose(), ["ended"]);
    assert.deepEqual(edited(), everything, "a second loss was not told");
  } finally {
    topology.close();
  }
}
