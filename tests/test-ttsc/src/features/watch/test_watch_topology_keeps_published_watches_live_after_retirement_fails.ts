import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { syncWatchers } from "../../../../../packages/ttsc/src/launcher/internal/watch/syncWatchers";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies retirement cannot leave a published watch in setup (#3397).
 *
 * 1. Replace one compiler member with another and fail the old handle's close.
 * 2. End the new watch and require its replacement without another listing.
 * 3. Send a changed file through both generations and check delivery and cleanup.
 * 4. End a live watch while another one opens and refuses subscription.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology handles two compiler populations, an interrupted refresh and the live backend error that follows it.
 * @evidence contracts/testing.md#independent-expectations The old close throws its own error. One live failure opens one successor. Only the successor can announce the authored edit.
 * @evidence contracts/testing.md#distinguishing-cases The retired handle delivers first. The separate reconciliation calls a live error during another subscription, then rejects that subscription and checks its late callback.
 * @evidence contracts/testing.md#execution-ownership This unit supplies both watch operations and the compiler listing. The test owns the callbacks and temporary sources.
 */
export async function test_watch_topology_keeps_published_watches_live_after_retirement_fails(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-published-"),
  );
  const first = path.join(root, "first.ts");
  const second = path.join(root, "second.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, '{"files":[]}');
  for (const file of [first, second]) fs.writeFileSync(file, "export {};");
  const refusal = new Error("obsolete close");
  const ended = new Error("lost live handle");
  const errors: unknown[] = [];
  const changes: unknown[] = [];
  const closed: number[] = [];
  const handles: { change(): void; fail(error: Error): void }[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const open = ((
    location: fs.PathLike,
    _options: unknown,
    notify: (event: string, filename: null) => void,
  ) => {
    const file = path.resolve(String(location));
    if (file !== first && file !== second) return { close() {}, on() {} };
    const index = handles.length;
    return {
      on(_event: string, fail: (error: Error) => void) {
        handles.push({ change: () => notify("change", null), fail });
      },
      close() {
        closed.push(index);
        if (file === first) throw refusal;
      },
    };
  }) as unknown as FilesystemWatch;
  let member = first;
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => errors.push(error),
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    open,
    undefined,
    () => [member],
    undefined,
    undefined,
    undefined,
    undefined,
    { platform: "darwin", streams: () => false },
  );
  try {
    topology.refresh(false);
    await topology.whenIdle();
    member = second;
    assert.throws(
      () => topology.refresh(true, [second]),
      (error: unknown) => error === refusal,
    );
    assert.equal(handles.length, 2);
    handles[1]!.fail(ended);
    assert.equal(
      handles.length,
      3,
      "published file watch was treated as setup",
    );
    await topology.whenIdle();
    assert.deepEqual(closed, [0, 1]);
    assert.deepEqual(errors, [ended]);
    changes.length = 0;
    fs.writeFileSync(second, "export const next = true;");
    handles[1]!.change();
    assert.deepEqual(changes, []);
    handles[2]!.change();
    assert.deepEqual(changes, [{ kind: "compiler", path: second }]);
  } finally {
    topology.close();
  }
  assert.deepEqual(closed, [0, 1, 2]);
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));

  const live = new Map<string, DirectoryWatcher>();
  const phases: string[] = [];
  const active: (() => boolean)[] = [];
  let end!: (error: Error) => void;
  const complete = syncWatchers(
    live,
    new Map([
      ["live", "live"],
      ["refused", "refused"],
    ]),
    (location, _key, current): DirectoryWatcher => {
      assert.ok(current());
      active.push(current);
      return {
        on(_event, report) {
          if (location === "live") end = report;
          else {
            end(ended);
            report(refusal);
          }
        },
        close: () => assert.equal(current(), false),
      };
    },
    (location, _error, _missing, lost) =>
      phases.push(lost ? `ended ${location}` : `setup ${location}`),
  );
  assert.equal(complete, false);
  assert.deepEqual(phases, ["ended live", "setup refused"]);
  assert.deepEqual(
    active.map((current) => current()),
    [false, false],
  );
  assert.equal(live.size, 0);
}
