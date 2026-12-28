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
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an edit of a declared glob's file walks no directory, whatever
 * letters its name has, and walks once a file beside it is gone
 * (samchon/ttsc#2113).
 *
 * The index of declared inputs answers for ASCII names alone, because other
 * letters fold differently per filesystem. An edit under another name looks at
 * every declaration. It must still leave the directories alone, or each save of
 * such a document walks the whole tree of the glob.
 *
 * 1. Declare a glob over two documents, one of them with a name outside ASCII, and
 *    count the directories read below its root.
 * 2. Edit that document: assert one change and no directory read.
 * 3. Replace the other document by one of another name without an event, then edit
 *    the first again: assert one change without a path that names both moves.
 * 4. Deliver the late events of the two: assert no further change.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded events over real files; the reported changes and the directories it reads through its supplied operation are observed.
 * @evidence contracts/testing.md#independent-expectations An edit adds and removes no file, so no directory has to be read for it. The case writes every later move itself and so knows that three inputs moved at once.
 * @evidence contracts/testing.md#distinguishing-cases An unmoved set of files is kept without a walk, while a file that left it forces the walk that also finds the new one. Late events stay silent only if that walk admitted both moves. The ASCII names of the same glob belong to the unit of the declared input index.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary project, recorded watchers and a supplied compiler listing; it counts work and measures no time.
 */
export async function test_watch_topology_keeps_glob_matches_while_a_file_of_any_name_is_edited(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-glob-names-"),
  );
  const source = path.join(root, "src", "main.ts");
  const docs = path.join(root, "docs");
  // The letter has no decomposed form, so every filesystem returns this name.
  const named = path.join(docs, "guide", "br\u00f8d.md");
  const peer = path.join(docs, "peer.md");
  const added = path.join(docs, "added.md");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(path.dirname(named), { recursive: true });
  fs.writeFileSync(source, "export {};\n");
  fs.writeFileSync(named, "first\n");
  fs.writeFileSync(peer, "peer\n");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );

  const changes: WatchInputChange[] = [];
  const walked: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: root, files: [], projectRoot: root, tsconfig },
    {
      onError: (location, error) => {
        throw new Error(`watch error on ${location}`, { cause: error });
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => {
        throw new Error("unexpected topology change");
      },
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    ((location: fs.PathLike, options?: unknown) => {
      if (String(location).startsWith(docs)) walked.push(String(location));
      return Reflect.apply(fs.readdirSync, fs, [location, options]);
    }) as typeof fs.readdirSync,
    () => [source],
  );
  /** What one delivered event reported and which directories it read. */
  const deliver = async (location: string, event: string) => {
    walked.length = 0;
    deliverWatchEvent(recorder.watchers, location, event);
    await topology.whenIdle();
    return { changes: changes.splice(0), walked: [...walked] };
  };
  try {
    topology.setProjectInputs({
      files: [],
      globs: [path.join(docs, "**", "*.md")],
      root,
    });
    topology.refresh(false);
    await topology.whenIdle();
    changes.length = 0;

    fs.writeFileSync(named, "second edit\n");
    assert.deepEqual(await deliver(named, "change"), {
      changes: [{ kind: "project", path: named }],
      walked: [],
    });

    fs.rmSync(peer);
    fs.writeFileSync(added, "added\n");
    fs.writeFileSync(named, "third edit of it\n");
    const moved = await deliver(named, "change");
    assert.deepEqual(moved.changes, [
      { invalidate: true, kind: "project", path: undefined },
    ]);
    assert.deepEqual(moved.walked.sort(), [docs, path.dirname(named)]);

    assert.deepEqual((await deliver(peer, "rename")).changes, []);
    assert.deepEqual((await deliver(added, "rename")).changes, []);
  } finally {
    topology.close();
  }
}
