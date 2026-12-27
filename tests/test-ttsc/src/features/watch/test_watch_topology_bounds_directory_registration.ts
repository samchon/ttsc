import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a new directory tree needs one registration walk, even when an
 * output inside it must stay unwatched (#3448).
 *
 * 1. Move in an empty tree with an output and a chain of source directories.
 *    Stop a repeated output walk by refusing the fourth read.
 * 2. Require at most one discovery and one registration read per directory.
 *    Only an output without compiler inputs can go unwatched.
 * 3. Deliver the first source at the bottom of the tree. Repeat with the
 *    output at the source root and at the project root.
 *
 * @evidence contracts/testing.md#behavioral-verification The real topology consumes a rename and a later source event through recorded watches. Its directory reader counts visits and bounds a faulty loop.
 * @evidence contracts/testing.md#independent-expectations One read discovers the children and one observes the registration window. The supplied membership locates the source independently of the output layout.
 * @evidence contracts/testing.md#distinguishing-cases A product-only descendant contrasts with two mixed output roots. A chain distinguishes a single walk from a recursive walk per child.
 * @evidence contracts/testing.md#execution-ownership The source unit owns its temporary project and recorded per-directory subscriptions. Both listing operations and the host answer stay in process.
 */
export async function test_watch_topology_bounds_directory_registration(): Promise<void> {
  for (const outDir of ["src/new/dist", "src", "."]) {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-watch-registration-"),
    );
    const src = path.join(root, "src");
    const main = path.join(src, "main.ts");
    const tsconfig = path.join(root, "tsconfig.json");
    fs.mkdirSync(src);
    fs.writeFileSync(main, "export {};\n");
    fs.writeFileSync(
      tsconfig,
      JSON.stringify({ compilerOptions: { outDir }, include: ["src"] }),
    );
    const tree = path.join(src, "new");
    const dist = path.join(tree, "dist");
    const bottom = path.join(tree, "a", "b", "c", "d");
    const reads = new Map<string, number>();
    const asked: string[] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      { cwd: root, projectRoot: root, tsconfig, files: [], emit: true },
      {
        onError: (_, error) => {
          throw error;
        },
        onInputChange: () => undefined,
        onMembershipCandidates: async (files) => {
          asked.push(...files);
          return "same";
        },
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => [main],
      undefined,
      {
        ...WatchFileSnapshot,
        readEntries: (directory) => {
          const count = (reads.get(directory) ?? 0) + 1;
          reads.set(directory, count);
          if (directory === dist && count >= 4)
            throw new Error("output walk exceeded its budget");
          return fs.readdirSync(directory, { withFileTypes: true });
        },
      },
      async () => [main],
      undefined,
      { platform: "linux", streams: () => true },
    );
    try {
      topology.refresh(false);
      await topology.whenIdle();
      reads.clear();
      fs.mkdirSync(dist, { recursive: true });
      fs.mkdirSync(bottom, { recursive: true });
      deliverWatchEvent(recorder.watchers, tree, "rename");
      await topology.whenIdle();
      assert.ok(
        (reads.get(dist) ?? 0) <= 2,
        "revisited an output during registration",
      );
      assert.ok(reads.has(bottom), "the walk reached the last child");
      for (const [directory, count] of reads) {
        assert.ok(count <= 2, `${directory} was read ${count} times`);
        const watches = recorder.watchers.filter(
          ({ location }) => location === directory,
        );
        const excluded = directory === dist && outDir === "src/new/dist";
        assert.equal(watches.length, excluded ? 0 : 1, directory);
        assert.ok(watches.every(({ active }) => active));
      }
      const first = path.join(bottom, "first.ts");
      fs.writeFileSync(first, "export {};\n");
      deliverWatchEvent(recorder.watchers, first, "rename");
      await topology.whenIdle();
      assert.deepEqual(asked, [first]);
    } finally {
      topology.close();
    }
    assert.ok(recorder.watchers.every(({ active }) => !active));
  }
}
