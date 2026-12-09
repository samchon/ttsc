import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { registeredDirectoriesMayHoldInputs } from "../../../../../packages/ttsc/src/launcher/internal/watch/registeredDirectoriesMayHoldInputs";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a registration's inspection finds a source created deep below a
 * subdirectory whose own time stayed put (samchon/ttsc#2016).
 *
 * A directory's time moves only when its direct entries change. The inspection
 * walked an unwatched subdirectory only when that time moved, so a source
 * created in `a/b/c` between the membership read and the registration of the
 * directory holding `a` was never found and stayed out of membership.
 *
 * 1. Register a directory holding `a/b/c`, all older than the read, and create a
 *    source in `a/b/c` after it: assert the inspection answers that a listing
 *    is needed.
 * 2. Inspect the same tree with only a file the compiler cannot read added: assert
 *    no listing is needed.
 * 3. Put more entries below `a` than the walk may visit: assert the inspection
 *    answers that a listing is needed rather than guessing.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual inspection walks a real temporary tree with native directory reads and file times; its boolean answer is the observed behavior.
 * @evidence contracts/testing.md#independent-expectations Which file was created after the read, which names are readable and how many entries lie below the subdirectory are authored, so each answer follows from the fixture alone.
 * @evidence contracts/testing.md#distinguishing-cases A readable source versus an unreadable file below unchanged subdirectories separates a needed listing from none; an over-cap tree separates a bounded doubt from a found entry.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary tree and supplies the membership, readability and settledness the topology would; no watcher or compiler starts.
 */
export function test_registered_directories_may_hold_inputs_walks_unchanged_subdirectories(): void {
  const inspect = (root: string, since: number): boolean =>
    registeredDirectoriesMayHoldInputs({
      changedAt: (location) => {
        try {
          return fs.statSync(location).mtimeMs;
        } catch {
          return undefined;
        }
      },
      directories: [root],
      known: () => false,
      readable: (file) => file.endsWith(".ts"),
      settled: (directory) => directory === root,
      since,
    });
  // A tree older than the read: every directory's time predates it.
  const tree = (prefix: string) => {
    const root = TestProject.physicalPath(TestProject.tmpdir(prefix));
    const deepest = path.join(root, "a", "b", "c");
    fs.mkdirSync(deepest, { recursive: true });
    const old = new Date(Date.now() - 60_000);
    for (const directory of [
      path.join(root, "a"),
      path.join(root, "a", "b"),
      deepest,
    ])
      fs.utimesSync(directory, old, old);
    return { deepest, root };
  };

  // 1. A source created deep below unchanged subdirectories.
  const created = tree("ttsc-registered-deep-");
  const since = Date.now();
  fs.writeFileSync(
    path.join(created.deepest, "created.ts"),
    "export const created = 1;\n",
  );
  assert.equal(
    inspect(created.root, since),
    true,
    "a source created below a subdirectory whose own time stayed put needs a listing",
  );

  // 2. Only a file the compiler cannot read.
  const unreadable = tree("ttsc-registered-unreadable-");
  const before = Date.now();
  fs.writeFileSync(path.join(unreadable.deepest, "notes.md"), "notes\n");
  assert.equal(inspect(unreadable.root, before), false);

  // 3. More entries than the walk visits below an unwatched subdirectory.
  const crowded = tree("ttsc-registered-crowded-");
  for (let index = 0; index < 1_100; ++index)
    fs.writeFileSync(path.join(crowded.deepest, `${index}.md`), "");
  const old = new Date(Date.now() - 60_000);
  for (let index = 0; index < 1_100; ++index)
    fs.utimesSync(path.join(crowded.deepest, `${index}.md`), old, old);
  fs.utimesSync(crowded.deepest, old, old);
  assert.equal(
    inspect(crowded.root, Date.now()),
    true,
    "a walk that cannot see every entry answers that a listing is needed",
  );
}
