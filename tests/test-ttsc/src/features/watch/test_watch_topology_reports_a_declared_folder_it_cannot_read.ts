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
 * Verifies a folder below a declared glob that cannot be read is reported, and
 * one that vanished during the walk is not.
 *
 * A new file starts a walk of the glob. If the walk ended in silence, the file
 * would start no build and nobody would learn why. A folder that is gone holds
 * nothing, so it must not cost the rest of the walk.
 *
 * 1. Declare every document below a folder that also holds an output directory.
 * 2. Add a document while one folder refuses to be read: assert that refusal and
 *    no change.
 * 3. Tell the same document again once the folder can be read: assert its change.
 * 4. Add another document while the empty folder vanishes: assert its change and
 *    no error. No walk entered the output directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded events over real files. The case reads the changes and errors its owner receives and the folders it asks to read.
 * @evidence contracts/testing.md#independent-expectations The case supplies the error objects itself and creates each document, so the one allowed report of each step is known without the topology.
 * @evidence contracts/testing.md#distinguishing-cases A refused and a vanished folder raise errors that differ in their code alone. The refused walk keeps the document pending, since the same event reports it afterwards. A document in the output directory is never a match.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary project, recorded watchers and a supplied compiler listing. It starts no compiler and no watcher of the system.
 */
export async function test_watch_topology_reports_a_declared_folder_it_cannot_read(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-refused-folder-"),
  );
  TestProject.writeFiles(root, {
    "docs/first.md": "one\n",
    "docs/out/built.md": "made\n",
    "src/main.ts": "export const a = 1;\n",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { outDir: "docs/out", rootDir: "src" },
      files: ["src/main.ts"],
    }),
  });
  const docs = path.join(root, "docs");
  const moving = path.join(docs, "moving");
  fs.mkdirSync(moving);
  let failure: NodeJS.ErrnoException | undefined;
  const read: string[] = [];
  const changes: WatchInputChange[] = [];
  const errors: unknown[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => errors.push(error),
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    ((location: fs.PathLike, options?: unknown) => {
      read.push(String(location));
      if (failure !== undefined && String(location) === moving) throw failure;
      return fs.readdirSync(location, options as never);
    }) as typeof fs.readdirSync,
    () => [path.join(root, "src", "main.ts")],
  );
  const tell = async (location: string): Promise<void> => {
    changes.length = errors.length = 0;
    deliverWatchEvent(recorder.watchers, location, "rename");
    await topology.whenIdle();
  };
  try {
    topology.refresh(false);
    // The compiler's own folders were listed for their letter case.
    read.length = 0;
    topology.setProjectInputs({
      files: [],
      globs: [path.join(docs, "**", "*.md")],
      root,
    });
    await topology.whenIdle();
    assert.deepEqual(errors, []);

    // 2.
    const second = path.join(docs, "second.md");
    fs.writeFileSync(second, "two\n");
    failure = Object.assign(new Error("EACCES: refused"), { code: "EACCES" });
    await tell(second);
    assert.deepEqual(changes, []);
    assert.notEqual(errors.length, 0);
    for (const error of errors) assert.equal(error, failure);

    // 3.
    failure = undefined;
    await tell(second);
    assert.deepEqual(errors, []);
    assert.deepEqual(
      changes.map(({ kind, path: location }) => [kind, location]),
      [["project", second]],
    );

    // 4.
    const third = path.join(docs, "third.md");
    fs.writeFileSync(third, "three\n");
    failure = Object.assign(new Error("ENOENT: gone"), { code: "ENOENT" });
    await tell(third);
    assert.deepEqual(errors, []);
    assert.deepEqual(
      changes.map(({ kind, path: location }) => [kind, location]),
      [["project", third]],
    );
    assert.ok(read.includes(moving));
    assert.equal(read.includes(path.join(docs, "out")), false);
  } finally {
    topology.close();
  }
}
