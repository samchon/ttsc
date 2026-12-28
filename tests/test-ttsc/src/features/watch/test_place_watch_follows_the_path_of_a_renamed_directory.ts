import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PlaceWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/PlaceWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies a place is waited for under the present path of its directory.
 *
 * A macOS stream asks for a directory by its path. A directory renamed in
 * letter case alone is still found under the old name, so its watch was kept
 * and heard nothing more (samchon/ttsc#3689).
 *
 * 1. Wait for a file in a directory that a link names, and deliver the directory's
 *    own name: its watch is kept.
 * 2. Rename the directory and point the link at it, so the waiting path finds the
 *    same directory under another name. An unrelated event keeps the watch. The
 *    directory's own name opens one new watch under the new path.
 * 3. Create the file and deliver it to the new watch: it is told once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner decides over real directories; only the backend's watches are authored.
 * @evidence contracts/testing.md#independent-expectations The test names both paths of the one directory, so the path each watch must be opened under is known.
 * @evidence contracts/testing.md#distinguishing-cases The directory's own name with and without a rename, and an unrelated name after it. The link gives one directory two paths on every system.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned directory; no process or native watch starts.
 */
export async function test_place_watch_follows_the_path_of_a_renamed_directory(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-place-path-"));
  const [before, after, link] = ["before", "after", "link"].map((name) =>
    path.join(root, name),
  ) as [string, string, string];
  const point = (target: string): void =>
    fs.symlinkSync(
      target,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
  fs.mkdirSync(before);
  point(before);
  const place = path.join(link, "missing.ts");
  const backend = authorDirectoryWatches();
  const told: string[] = [];
  const watch = new PlaceWatch<{ path: string }>({
    hears: () => () => false,
    moved: ({ path: location }) => fs.existsSync(location),
    onError: (error) => {
      throw error;
    },
    onMoved: (places) => {
      told.push(...places.map(({ path: location }) => location));
      return [];
    },
    openDirectoryWatch: backend.open,
  });
  const deliver = async (name: string): Promise<void> => {
    backend.watches.find(({ active }) => active)!.listener("rename", name);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const opened = (): [string, boolean][] =>
    backend.watches.map(({ active, location }) => [location, active]);
  watch.expect([{ path: place }]);
  watch.settle();
  try {
    // 1.
    await deliver("before");
    assert.deepEqual(opened(), [[before, true]]);

    // 2.
    if (process.platform === "win32") fs.rmdirSync(link);
    else fs.unlinkSync(link);
    fs.renameSync(before, after);
    point(after);
    await deliver("unrelated.ts");
    assert.deepEqual(opened(), [[before, true]]);
    await deliver("before");
    assert.deepEqual(
      opened(),
      [
        [before, false],
        [after, true],
      ],
      "a renamed directory was heard under its old path",
    );

    // 3.
    fs.writeFileSync(place, "");
    await deliver("missing.ts");
    assert.deepEqual(told, [place]);
  } finally {
    watch.close();
  }
}
