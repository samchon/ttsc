import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a directory created under a watched root lists the whole program
 * only when it can hold something the compiler reads (samchon/ttsc#1973).
 *
 * Tools create and delete temporary directories under the project root and
 * under `node_modules` while a session runs, and each one started a listing of
 * the whole program.
 *
 * 1. Create an empty directory, a tree of logs and a directory below
 *    `node_modules`, and assert no listing.
 * 2. Create a source inside the first and assert its event lists.
 * 3. Create directories that arrive holding a nested source, a manifest, a link or
 *    a type directive name, and assert each lists.
 * 4. Where each directory needs a watch of its own, remove one of two empty
 *    directories and declare a file in the other a project input. The removed
 *    one is heard again on return. The other still hears a new source.
 *
 * The configuration changes while the first listing runs. What it admits comes
 * from the one reading before that, and from the next one afterwards.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded directory notifications over real directories; listings counted through its supplied compiler operation are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The compiler reads sources, manifests and what links reach, and nothing in an empty or log directory, so the listing counts are authored from those facts.
 * @evidence contracts/testing.md#distinguishing-cases Empty, log-only and installed directories contrast with ones holding a nested source, a manifest, a link, a first mapped file and a name below @types. A later source is heard even beside an unrelated project input (#3448).
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_lists_only_for_directories_that_can_hold_an_input(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-created-directories-"),
  );
  const source = path.join(root, "src", "main.ts");
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(path.join(root, "node_modules", "@types"), { recursive: true });
  fs.writeFileSync(source, "export const a = 1;\n");
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true }, extends: "./base" }),
  );
  const base = path.join(root, "base.json");
  const mapping = JSON.stringify({
    contentMappers: [{ extensions: [".data", "view.html"], package: "m" }],
  });
  fs.writeFileSync(base, mapping);
  const declared = path.join(root, "node_modules", "index.d.ts");
  const typed = path.join(root, "node_modules", "@types", "index.d.ts");
  for (const file of [declared, typed]) fs.writeFileSync(file, "export {};\n");
  let listings = 0;
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      emit: false,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => undefined,
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      // The mappers come from the reading that found the project.
      if (++listings === 1) fs.writeFileSync(base, "{}");
      return [source, declared, typed];
    },
  );
  const expectListing = async (
    label: string,
    directory: string,
    listed: boolean,
  ) => {
    const before = listings;
    deliverWatchEvent(recorder.watchers, directory, "rename");
    await topology.whenIdle();
    assert.equal(listings > before, listed, label);
  };
  const create = (name: string, files: Record<string, string> = {}) => {
    const directory = path.join(root, name);
    fs.mkdirSync(directory, { recursive: true });
    for (const [file, text] of Object.entries(files)) {
      const location = path.join(directory, file);
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, text);
    }
    return directory;
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();
    await expectListing(
      "a file mapped by the configuration read once",
      create("early", { "first.data": "x" }),
      true,
    );
    await expectListing(
      "a file no mapper of the next reading admits",
      create("unmapped", { "first.data": "x" }),
      false,
    );
    fs.writeFileSync(base, mapping);

    // 1. Directories that can hold no input.
    const empty = create("empty");
    await expectListing("an empty directory", empty, false);
    await expectListing(
      "a tree of logs",
      create("logs", { "a.log": "x", "nested/deeper/b.txt": "x" }),
      false,
    );
    await expectListing(
      "an installed cache",
      create("node_modules/.churn", { "t0/x.txt": "x" }),
      false,
    );

    // 2. A source created later announces itself.
    const added = path.join(empty, "added.ts");
    fs.writeFileSync(added, "export {};\n");
    await expectListing("a source created later", added, true);

    // 3. Directories that arrive holding an input.
    await expectListing(
      "a nested source",
      create("moved", { "nested/deeper/source.ts": "export {};\n" }),
      true,
    );
    await expectListing(
      "a manifest",
      create("node_modules/dep", { "package.json": "{}\n" }),
      true,
    );
    // A content mapper admits names no current member shows yet.
    await expectListing(
      "a mapped file",
      create("mapped", { "nested/first.DATA": "x" }),
      true,
    );
    const view = path.join(empty, "first.view.html");
    fs.writeFileSync(view, "x");
    await expectListing("a mapped file created later", view, true);
    const page = path.join(empty, "page.html");
    fs.writeFileSync(page, "x");
    await expectListing("a file the mapper does not admit", page, false);
    const linked = create("linked");
    fs.symlinkSync(
      path.dirname(source),
      path.join(linked, "target"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expectListing("a link", linked, true);
    await expectListing(
      "a type directive name",
      create("node_modules/@types/dep"),
      true,
    );
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
  await observe();
}

/**
 * Create two empty directories, remove one and create it again, and declare a
 * file in the other.
 */
async function observe(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-observed-directories-"),
  );
  const main = path.join(root, "src", "main.ts");
  fs.mkdirSync(path.dirname(main));
  fs.writeFileSync(main, "export {};\n");
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );
  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const questions: string[] = [];
  const topology = new WatchTopology(
    { cwd: root, emit: false, files: [], projectRoot: root, tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: () => undefined,
      onMembershipCandidates: async (files) => {
        questions.push(...files);
        return "same";
      },
      onTopologyChange: () => undefined,
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => [main],
    undefined,
    undefined,
    undefined,
    undefined,
    // Each directory needs a watch of its own.
    { platform: "linux", streams: () => true },
  );
  const announce = async (directory: string): Promise<void> => {
    deliverWatchEvent(watchers, directory, "rename");
    await topology.whenIdle();
  };
  const create = async (name: string) => {
    const directory = path.join(root, "src", name);
    fs.mkdirSync(directory);
    await announce(directory);
    const watcher = watchers.find(
      ({ active, location }) => active && location === directory,
    );
    assert.ok(watcher !== undefined, `${name} is heard while it is empty`);
    return { directory, watcher };
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();
    const removed = await create("removed");
    const declared = await create("declared");
    fs.rmdirSync(removed.directory);
    await announce(removed.directory);
    assert.equal(removed.watcher.active, false, "a removed one is released");
    assert.equal(declared.watcher.active, true);
    await create("removed");
    topology.setProjectInputs({
      files: [path.join(declared.directory, "data.txt")],
      globs: [],
      root,
    });
    await topology.whenIdle();
    assert.equal(
      declared.watcher.active,
      true,
      "a project input cannot retire compiler coverage",
    );
    const source = path.join(declared.directory, "first.ts");
    fs.writeFileSync(source, "export {};\n");
    questions.length = 0;
    await announce(source);
    assert.deepEqual(questions, [source]);
  } finally {
    topology.close();
  }
}
