import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a named project-input notification reads the named file's bytes and
 * only the other files whose metadata moved, also when the notification names
 * nothing (samchon/ttsc#1748, samchon/ttsc#2147).
 *
 * Every project-input notification hashed every matched file, so one edit read
 * the whole declared population once per notification.
 *
 * 1. Edit one of two documents and deliver a notification naming it: only it is
 *    read and reported.
 * 2. Deliver a notification naming the unchanged one: its bytes are read, and
 *    nothing is reported.
 * 3. Deliver a notification that names nothing: no file is read. Rewrite a
 *    document with equal size and restored modification time and repeat it:
 *    only that document is read, and the rewrite is reported.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications over real files; the reads it asked its supplied file reader for and the reported project changes are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The authored rewrite keeps size and modification time equal, so only the change time the filesystem itself sets can select it.
 * @evidence contracts/testing.md#distinguishing-cases A notification naming the edited file, one naming an unchanged file, one naming nothing without a change and one naming nothing after a restored-time rewrite are separate rows.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_reads_only_the_named_project_input(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-named-project-input-"),
  );
  const docs = path.join(root, "docs");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(docs, { recursive: true });
  fs.writeFileSync(path.join(root, "src", "main.ts"), "export const a = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  const edited = path.join(docs, "edited.md");
  const rewritten = path.join(docs, "rewritten.md");
  const fixed = new Date("2020-01-02T03:04:05.000Z");
  for (const file of [edited, rewritten]) {
    fs.writeFileSync(file, "before\n");
    fs.utimesSync(file, fixed, fixed);
  }

  const changes: WatchInputChange[] = [];
  const reads: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => [path.join(root, "src", "main.ts")],
    undefined,
    {
      ...WatchFileSnapshot,
      read: (location) => {
        if (path.dirname(location) === docs)
          reads.push(path.basename(location));
        return WatchFileSnapshot.read(location);
      },
    },
  );
  const reported = () =>
    changes.flatMap((change) =>
      change.kind === "project" && change.path !== undefined
        ? [path.basename(change.path)]
        : [],
    );
  try {
    topology.refresh(false);
    topology.setProjectInputs({
      files: [edited, rewritten],
      globs: [],
      reloadDirectories: [],
      reloadFiles: [],
      root,
    });
    await settleWatchEvents();
    const reset = (): void => {
      changes.length = 0;
      reads.length = 0;
    };

    // 1. The named, edited document.
    reset();
    fs.writeFileSync(edited, "after, longer\n");
    deliverWatchEvent(recorder.watchers, edited, "change");
    await settleWatchEvents();
    assert.deepEqual([...new Set(reads)], ["edited.md"], "one file is read");
    assert.deepEqual(reported(), ["edited.md"], "and reported");

    // 2. The named, unchanged document.
    reset();
    deliverWatchEvent(recorder.watchers, rewritten, "change");
    await settleWatchEvents();
    assert.deepEqual(
      [...new Set(reads)],
      ["rewritten.md"],
      "its name reads it",
    );
    assert.deepEqual(changes, [], "and equal bytes report nothing");

    // 3. A notification that lost its name.
    const unnamed = async (): Promise<void> => {
      const observers = recorder.watchers.filter((entry) => {
        const relative = path.relative(entry.location, rewritten);
        return (
          entry.active &&
          !relative.startsWith("..") &&
          !path.isAbsolute(relative)
        );
      });
      assert.notEqual(observers.length, 0, "a watcher observes the documents");
      for (const observer of observers)
        observer.listener("change", null as unknown as string);
      await settleWatchEvents();
      await topology.whenIdle();
    };
    reset();
    await unnamed();
    assert.deepEqual(reads, [], "nothing moved, so nothing is read");
    assert.deepEqual(changes, []);
    fs.writeFileSync(rewritten, "BEFORE\n");
    fs.utimesSync(rewritten, fixed, fixed);
    await unnamed();
    assert.deepEqual([...new Set(reads)], ["rewritten.md"], "one file moved");
    assert.deepEqual(
      [...new Set(reported())],
      ["rewritten.md"],
      "the rewrite is reported",
    );
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
