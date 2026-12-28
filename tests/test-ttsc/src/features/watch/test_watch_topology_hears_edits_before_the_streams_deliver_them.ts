import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies macOS hears an edit through a second source before its event streams
 * deliver it, and that the later delivery of the same edit adds nothing.
 *
 * The streams hold a change back for up to 100 ms (samchon/ttsc#2934). The
 * second source may only hasten: it covers whole trees with one watch each,
 * decides tracked files alone, and may fail or fall silent without a word.
 *
 * 1. Watch a project with a member outside its root and one in a package, under
 *    each platform's watches: only macOS with streams opens early watches, one
 *    for the project and one for the outside directory.
 * 2. Edit a member and let the early watch name it, then its directory: the edit
 *    is reported once. The same holds for a member whose name is not ASCII, and
 *    for equal bytes, which are announced as one rewrite.
 * 3. Name a file that did not move, two outside the Program and none at all:
 *    nothing is reported.
 * 4. Remove a member: it is reported as with a watch of its own.
 * 5. Let the early watch fail: no error is told, the directory still reports an
 *    edit, and the next refresh opens the watch again.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual topology opens recorded watchers over real files; the watchers it holds, the changes, rewrites and errors it tells are observed.
 * @evidence contracts/testing.md#independent-expectations The authored layout fixes the two early roots, and each authored write fixes whether bytes moved.
 * @evidence contracts/testing.md#distinguishing-cases Four backends; an edit against a rewrite, an unmoved, an unknown and an unnamed file, a removal, and a failed source.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; no compiler or OS subscription starts.
 */
export async function test_watch_topology_hears_edits_before_the_streams_deliver_them(): Promise<void> {
  for (const [platform, streams] of [
    ["win32", false],
    ["linux", false],
    ["darwin", false],
    ["darwin", true],
  ] as const) {
    const parent = TestProject.physicalPath(
      TestProject.tmpdir(`ttsc-watch-early-${platform}-`),
    );
    const root = path.join(parent, "app");
    const shared = path.join(parent, "shared");
    const main = path.join(root, "src", "main.ts");
    const peer = path.join(root, "src", "peer.ts");
    const deep = path.join(root, "src", "deep", "leaf.ts");
    const outside = path.join(shared, "index.ts");
    const installed = path.join(
      parent,
      "node_modules",
      "library",
      "index.d.ts",
    );
    const accented = path.join(root, "src", "caf\u00e9.ts");
    const members = [main, peer, deep, accented, outside, installed];
    for (const file of members) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "export {};\n");
    }
    const tsconfig = path.join(root, "tsconfig.json");
    fs.writeFileSync(
      tsconfig,
      JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    );

    const changes: WatchInputChange[] = [];
    const rewrites: (string | undefined)[] = [];
    const errors: unknown[] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const early = recordWatchers(watchDirectoryThroughFsWatch);
    const failures: ((error: Error) => void)[] = [];
    const topology = new WatchTopology(
      { cwd: root, files: [], projectRoot: root, tsconfig },
      {
        onError: (_location, error) => errors.push(error),
        onInputChange: (change) => changes.push(change),
        onRewrite: (change) => rewrites.push(change.path),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => members.filter((file) => fs.existsSync(file)),
      undefined,
      undefined,
      undefined,
      undefined,
      { platform, streams: () => streams },
    );
    topology.hearEditsEarly(((
      ...request: Parameters<typeof early.openFileWatch>
    ) => {
      const watcher = early.openFileWatch(...request);
      return {
        close: () => watcher.close(),
        on: (_event: "error", listener: (error: Error) => void) =>
          failures.push(listener),
      };
    }) as unknown as Parameters<WatchTopology["hearEditsEarly"]>[0]);
    const active = (): IRecordedWatcher[] =>
      early.watchers.filter((watcher) => watcher.active);
    const told = async (): Promise<WatchInputChange[]> => {
      await topology.whenIdle();
      return changes.splice(0);
    };
    /** Let the project's early watch name a file. */
    const name = (location: string | null): void =>
      active()
        .find((watcher) => watcher.location === root)!
        .listener(
          "change",
          location === null ? null : path.relative(root, location),
        );
    /** Let the watch of its directory name it, as the streams do later. */
    const deliver = (location: string, event: string): void => {
      const watcher = recorder.watchers.find(
        (one) => one.active && one.location === path.dirname(location),
      );
      assert.ok(watcher, `a watch of the directory of ${location}`);
      watcher.listener(event, path.basename(location));
    };
    try {
      topology.refresh(false);
      assert.deepEqual(active(), [], "the refresh does not wait for them");
      assert.deepEqual(await told(), []);
      // 1.
      const hastens = platform === "darwin" && streams;
      assert.deepEqual(
        active()
          .map(({ location, recursive }) => ({ location, recursive }))
          .sort((left, right) => (left.location < right.location ? -1 : 1)),
        hastens
          ? [
              { location: root, recursive: true },
              { location: shared, recursive: true },
            ]
          : [],
        `${platform}, streams ${streams}`,
      );
      if (!hastens) continue;

      // 2.
      for (const file of [deep, accented]) {
        fs.writeFileSync(file, "export const a = 1;\n");
        name(file);
        assert.deepEqual(changes, [{ kind: "compiler", path: file }]);
        deliver(file, "change");
        assert.deepEqual(await told(), [{ kind: "compiler", path: file }]);
      }

      const moved = Date.now() / 1_000 + 60;
      fs.writeFileSync(main, "export {};\n");
      fs.utimesSync(main, moved, moved);
      name(main);
      deliver(main, "change");
      assert.deepEqual(await told(), []);
      assert.deepEqual(rewrites, [main]);

      // 3.
      const unknown = ["notes.txt", "r\u00e9sum\u00e9.txt"].map((file) =>
        path.join(root, file),
      );
      for (const file of unknown) fs.writeFileSync(file, "text\n");
      for (const location of [main, ...unknown, null]) name(location);
      assert.deepEqual(await told(), []);
      assert.deepEqual(rewrites, [main]);

      // 4.
      fs.rmSync(peer);
      name(peer);
      assert.deepEqual(
        (await told()).map((change) => change.path),
        [peer],
      );
      deliver(peer, "rename");
      assert.deepEqual(await told(), []);

      // 5.
      const [project] = active().filter(({ location }) => location === root);
      failures[early.watchers.findIndex((watcher) => watcher === project)]!(
        new Error("ended"),
      );
      assert.ok(!project!.active);
      fs.writeFileSync(main, "export const b = 1;\n");
      deliver(main, "change");
      assert.deepEqual(await told(), [{ kind: "compiler", path: main }]);
      topology.refresh(false);
      await topology.whenIdle();
      assert.equal(
        active().filter(({ location }) => location === root).length,
        1,
        "opened again",
      );
    } finally {
      topology.close();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(active(), []);
  }
}
