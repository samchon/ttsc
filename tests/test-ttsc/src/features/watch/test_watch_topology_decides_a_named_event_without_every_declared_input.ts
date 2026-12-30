import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one created, renamed or deleted file costs the declared inputs it
 * can concern, however many are declared (samchon/ttsc#2148).
 *
 * Workspace ownership declares four missing paths per imported source
 * directory, and any new file in one of them examined every declared path.
 *
 * 1. Declare those paths for 10 and for 40 directories. Create, rename and delete
 *    an unrelated file, and on Windows report its directory: the path
 *    components resolved, the stats and the reads are equal at both sizes, and
 *    nothing is reported. The deleted name has to resolve a component.
 * 2. Declare one more existing file: one file is read.
 * 3. Create, replace and delete a declared manifest, rename a directory above
 *    others away and back, retarget a declared link's directory and change a
 *    declared file under another spelling: each is reported. The created
 *    manifest has to be examined and read.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications over real files; the case policy each resolved path component asks for, its metadata reads and its content reads are counted through supplied operations.
 * @evidence contracts/testing.md#independent-expectations The unrelated name is declared nowhere, so its cost may not depend on the population; the test makes every change it expects reported.
 * @evidence contracts/testing.md#distinguishing-cases The two populations differ only in size; unrelated and declared names share a directory, and each way of moving a declared input is a separate step. Each counter has to move once, so one that nobody calls fails.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects, recorded watchers and counted reads, which forward to the native ones; no compiler or OS subscription starts.
 */
export async function test_watch_topology_decides_a_named_event_without_every_declared_input(): Promise<void> {
  const [small, large] = [await measure(10), await measure(40)];
  assert.deepEqual(large, small, "the cost follows the event");
}

async function measure(size: number): Promise<Record<string, number>> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-declared-"),
  );
  const project = path.join(root, "app");
  const source = path.join(root, "lib", "src");
  const directories = Array.from({ length: size }, (_, index) =>
    path.join(source, `part${String(index).padStart(3, "0")}`),
  );
  for (const directory of [path.join(project, "src"), ...directories])
    fs.mkdirSync(directory, { recursive: true });
  for (const directory of directories)
    fs.writeFileSync(path.join(directory, "source.ts"), "export {};\n");
  const main = path.join(project, "src", "main.ts");
  fs.writeFileSync(main, "export const a = 1;\n");
  const tsconfig = path.join(project, "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({
      compilerOptions: { noEmit: true },
      files: ["src/main.ts"],
    }),
  );
  for (const target of ["first", "second"]) {
    fs.mkdirSync(path.join(root, target));
    fs.writeFileSync(path.join(root, target, "guide.md"), target);
  }
  const link = path.join(directories[6]!, "linked");
  fs.symlinkSync(path.join(root, "first"), link, "junction");
  const files = [
    ...directories.flatMap((directory) =>
      [
        "pnpm-workspace.yaml",
        "package.json",
        "package.json5",
        "package.yaml",
      ].map((name) => path.join(directory, name)),
    ),
    path.join(link, "guide.md"),
  ];

  let resolved = 0;
  let stats = 0;
  let reads = 0;
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: project, files: [], projectRoot: project, tsconfig },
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
    () => [main],
    () => {
      const observe = createCaseSensitivityObservations();
      return (directory) => {
        resolved++;
        return observe(directory);
      };
    },
    {
      ...WatchFileSnapshot,
      read: (location) => {
        reads++;
        return WatchFileSnapshot.read(location);
      },
      stat: (location) => {
        stats++;
        return WatchFileSnapshot.stat(location);
      },
    },
  );
  const publish = (declared: readonly string[]): void =>
    topology.setProjectInputs({
      files: declared,
      globs: [],
      reloadDirectories: [],
      reloadFiles: [],
      root: project,
    });
  const settle = async (): Promise<void> => {
    await topology.whenIdle();
  };
  const costs: Record<string, number> = {};
  const unrelated = async (
    step: string,
    entry: string,
    type = "rename",
  ): Promise<void> => {
    resolved = stats = reads = changes.length = 0;
    deliverWatchEvent(recorder.watchers, entry, type);
    await settle();
    assert.deepEqual(changes, [], `${step} concerns no declared input`);
    costs[`${step} path components`] = resolved;
    costs[`${step} stats`] = stats;
    costs[`${step} reads`] = reads;
  };
  const moved = async (step: string, ...entries: string[]): Promise<void> => {
    changes.length = 0;
    for (const entry of entries)
      deliverWatchEvent(recorder.watchers, entry, "rename");
    await settle();
    assert.ok(changes.length !== 0, `${step} is reported`);
    assert.ok(
      changes.every((change) => change.kind === "project"),
      `${step}: ${JSON.stringify(changes)}`,
    );
  };
  try {
    topology.refresh(false);
    publish(files);
    await settle();

    // 1. A name nobody declared.
    const created = path.join(directories[3]!, "unrelated.ts");
    const renamed = path.join(directories[3]!, "renamed.ts");
    fs.writeFileSync(created, "");
    await unrelated("create", created);
    if (process.platform === "win32")
      await unrelated("directory", directories[3]!, "change");
    fs.renameSync(created, renamed);
    await unrelated("rename away", created);
    await unrelated("rename here", renamed);
    fs.rmSync(renamed);
    await unrelated("delete", renamed);
    assert.notEqual(resolved, 0, "an absent name asks its folder's policy");

    // 2. One more declaration.
    const added = path.join(directories[4]!, "added.md");
    fs.writeFileSync(added, "added");
    await settle();
    reads = 0;
    publish([...files, added]);
    assert.equal(reads, 1, "one added declaration reads its file alone");
    await settle();

    // 3. Declared inputs.
    const manifest = path.join(directories[5]!, "package.json");
    fs.writeFileSync(manifest, "{}");
    stats = reads = 0;
    await moved("a new manifest", manifest);
    assert.ok(stats !== 0 && reads !== 0, "a declared input is looked at");
    const staged = path.join(root, "staged.json");
    fs.writeFileSync(staged, '{"name":"replaced"}');
    fs.renameSync(staged, manifest);
    await moved("an atomic replacement", manifest);
    const away = path.join(source, "away");
    fs.renameSync(directories[5]!, away);
    await moved("a renamed ancestor", directories[5]!);
    fs.renameSync(away, directories[5]!);
    await moved("its return", directories[5]!);
    fs.rmSync(manifest);
    await moved("a deleted manifest", manifest);
    fs.rmSync(link, { recursive: true });
    fs.symlinkSync(path.join(root, "second"), link, "junction");
    await moved("a retargeted link", link);
    // The cycle it starts publishes its inputs again.
    publish([...files, added]);
    await settle();
    const physical = path.join(root, "second", "guide.md");
    fs.writeFileSync(physical, "edited");
    await moved("the linked file under its physical name", physical);
    if (process.platform === "win32") {
      fs.writeFileSync(physical, "edited again");
      await moved("another case", path.join(root, "second", "GUIDE.md"));
    }
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
  return costs;
}
