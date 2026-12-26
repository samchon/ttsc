import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a failed close cannot consume a compiler edit (#3397).
 *
 * 1. Replace a source and refuse the old file watch's close.
 * 2. Check the new registration, edit delivery and original failure in order.
 * 3. Deliver the next edit on the retired and current handles.
 * 4. Close before error delivery and require shutdown to carry the failure.
 *
 * @evidence contracts/testing.md#behavioral-verification WatchTopology stamps two real file owners and processes the supplied watch callbacks.
 * @evidence contracts/testing.md#independent-expectations Each authored write changes the text once. Only the current handle may announce it. The exact thrown value must reach one recipient.
 * @evidence contracts/testing.md#distinguishing-cases The original handle fails, the replacement works, and shutdown can precede or follow error delivery.
 * @evidence contracts/testing.md#execution-ownership This source unit supplies compiler membership and both subscription operations. It opens no real watcher or compiler.
 */
export async function test_watch_topology_recovers_when_replaced_watches_fail_to_close(): Promise<void> {
  for (const stop of [false, true]) {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-watch-retirement-"),
    );
    const file = path.join(root, "main.ts");
    const tsconfig = path.join(root, "tsconfig.json");
    fs.writeFileSync(file, "export const value = 1;");
    fs.writeFileSync(tsconfig, JSON.stringify({ files: ["main.ts"] }));
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const failure = new Error("old owner refused close");
    const seen: unknown[] = [];
    const handles: (() => void)[] = [];
    const closed: number[] = [];
    const open = ((
      location: fs.PathLike,
      _options: unknown,
      notify: (event: string, filename: null) => void,
    ) => {
      if (path.resolve(String(location)) !== file)
        return { close() {}, on() {} };
      const index = handles.length;
      handles.push(() => notify("change", null));
      seen.push("open");
      return {
        close() {
          closed.push(index);
          if (index === 0) throw failure;
        },
        on() {},
      };
    }) as unknown as FilesystemWatch;
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (location, error) => seen.push(location, error),
        onInputChange: (change) => seen.push(change),
        onTopologyChange: () => seen.push("topology"),
      },
      recorder.openDirectoryWatch,
      open,
      undefined,
      () => [file],
      undefined,
      undefined,
      undefined,
      undefined,
      { platform: "darwin", streams: () => false },
    );
    try {
      topology.refresh(false);
      await topology.whenIdle();
      assert.deepEqual(seen.splice(0), ["open"]);
      const replacement = path.join(root, "replacement");
      fs.writeFileSync(replacement, "export const value = 2;");
      fs.renameSync(replacement, file);
      assert.doesNotThrow(
        handles[0]!,
        "failed close interrupted a replacement",
      );
      const edit = { kind: "compiler", path: file };
      assert.deepEqual(seen.splice(0), ["open", edit]);
      if (stop) {
        assert.throws(
          () => topology.close(),
          (error: unknown) => {
            return error === failure;
          },
        );
        await topology.whenIdle();
        assert.deepEqual(seen, []);
      } else {
        await topology.whenIdle();
        assert.equal(seen.length, 2);
        assert.equal(seen.shift(), file);
        assert.equal(seen.shift(), failure);
        fs.writeFileSync(file, "export const value = 3;");
        handles[0]!();
        assert.deepEqual(seen, []);
        handles[1]!();
        await topology.whenIdle();
        assert.deepEqual(seen, [edit]);
      }
    } finally {
      topology.close();
    }
    assert.deepEqual(closed, [0, 1]);
    assert.ok(recorder.watchers.every((watcher) => !watcher.active));
  }
}
