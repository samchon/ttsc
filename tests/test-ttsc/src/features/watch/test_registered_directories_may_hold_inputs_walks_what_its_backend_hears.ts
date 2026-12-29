import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { registeredDirectoriesMayHoldInputs } from "../../../../../packages/ttsc/src/launcher/internal/watch/registeredDirectoriesMayHoldInputs";
import { TestProject } from "../../../../utils/src/TestProject";
import { crowdDirectory } from "../../internal/crowdDirectory";

/**
 * Verifies a registration's inspection walks what its watch backend hears, and
 * nothing more (samchon/ttsc#2016, samchon/ttsc#2065).
 *
 * A recursive backend hears an entry at any depth, and a directory's time moves
 * only for its direct entries, so a source created in `a/b/c` is found only by
 * walking unchanged `a` and `a/b`. A per-directory backend hears a subdirectory
 * only when it appears, so the walk that entered every unchanged subdirectory
 * there counted a `node_modules` installed before the watch toward its bound
 * and answered that a listing was needed by its size alone. A watch's first
 * build in a workspace then listed its root project again (automovie run
 * 48231151118).
 *
 * 1. Under a recursive backend, create a source or only an unreadable file below
 *    subdirectories older than the read: assert only the source needs a
 *    listing.
 * 2. Exceed the walk limit for one of two observers of the same directory. Only
 *    the first needs a listing, and only for readable files (#3179).
 * 3. Under a per-directory backend, put the older readable crowd and a new source
 *    below unchanged subdirectories: assert no listing; install a package
 *    beside them after the read: assert a listing.
 * 4. Register a directory holding an older link to a directory of sources: assert
 *    no listing under either backend; add a link after the read: assert one.
 * 5. Let the reading of a registered directory fail: one that is gone holds
 *    nothing, and one that cannot be read may hold anything. So may every one
 *    while the time of the read is unknown.
 *
 * @evidence contracts/testing.md#behavioral-verification The inspection walks temporary trees with observer-owned directory listings and native entry times. Its boolean answer is the observed behavior.
 * @evidence contracts/testing.md#independent-expectations Which entries were created after the read, which names are readable, how many entries lie below each subdirectory and which backend is asked are authored, so each answer follows from the fixture alone.
 * @evidence contracts/testing.md#distinguishing-cases The same unchanged tree answers differently by backend reach; a readable versus an unreadable file and an over-cap readable versus unreadable crowd separate a needed listing from none; an older versus a newer link separates a link read as it is from one that may name anything; a vanished directory stands against an unreadable one.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary trees and supplies the membership, readability, settledness and backend reach the topology would; no watcher or compiler starts.
 */
export function test_registered_directories_may_hold_inputs_walks_what_its_backend_hears(): void {
  const view = crowdDirectory();
  const inspect = (
    root: string,
    since: number,
    recursive: boolean,
    observer = view,
  ): boolean =>
    registeredDirectoriesMayHoldInputs({
      changedAt: (location) => {
        try {
          return fs.lstatSync(observer.standIn(location)).mtimeMs;
        } catch {
          return undefined;
        }
      },
      directories: [root],
      readEntries: observer.readEntries,
      known: () => false,
      readable: (file) => file.endsWith(".ts"),
      recursive,
      settled: (directory) => directory === root,
      since,
    });
  const old = new Date(Date.now() - 60_000);
  // A tree older than the read: every directory's time predates it.
  const tree = (prefix: string) => {
    const root = TestProject.physicalPath(TestProject.tmpdir(prefix));
    const deepest = path.join(root, "a", "b", "c");
    fs.mkdirSync(deepest, { recursive: true });
    for (const directory of [
      path.join(root, "a"),
      path.join(root, "a", "b"),
      deepest,
    ])
      fs.utimesSync(directory, old, old);
    return { deepest, root };
  };
  const crowded = (
    prefix: string,
    extension: string,
    verify: (tree: { deepest: string; root: string }) => void,
  ): void => {
    const created = tree(prefix);
    const file = path.join(created.deepest, `older${extension}`);
    fs.writeFileSync(file, "");
    fs.utimesSync(file, old, old);
    fs.utimesSync(created.deepest, old, old);
    view.add(file, 1_099);
    verify(created);
  };

  // 1. A deep source or an unreadable file under a recursive backend.
  const created = tree("ttsc-registered-deep-");
  const since = Date.now();
  fs.writeFileSync(
    path.join(created.deepest, "created.ts"),
    "export const created = 1;\n",
  );
  assert.equal(
    inspect(created.root, since, true),
    true,
    "a source created below a subdirectory whose own time stayed put needs a listing",
  );
  const unreadable = tree("ttsc-registered-unreadable-");
  const before = Date.now();
  fs.writeFileSync(path.join(unreadable.deepest, "notes.md"), "notes\n");
  assert.equal(inspect(unreadable.root, before, true), false);

  // 2. More older files than the walk visits, under a recursive backend.
  crowded("ttsc-registered-crowded-", ".ts", ({ deepest, root }) => {
    const read = Date.now();
    assert.equal(
      inspect(root, read, true),
      true,
      "a walk that cannot see every readable file answers that a listing is needed",
    );
    assert.equal(inspect(root, read, true, crowdDirectory()), false);
    assert.deepEqual(fs.readdirSync(deepest), ["older.ts"]);
  });
  crowded("ttsc-registered-unselected-", ".md", ({ root }) =>
    assert.equal(
      inspect(root, Date.now(), true),
      false,
      "files no listing selects neither count nor need a listing",
    ),
  );

  // 3. A per-directory backend hears a subdirectory only when it appears.
  crowded("ttsc-registered-per-directory-", ".ts", ({ deepest, root }) => {
    const since = Date.now();
    fs.writeFileSync(path.join(deepest, "created.ts"), "export {};\n");
    assert.equal(
      inspect(root, since, false),
      false,
      "nothing below an unchanged subdirectory reaches a per-directory backend",
    );
    const modules = path.join(root, "node_modules", "pkg");
    fs.mkdirSync(modules, { recursive: true });
    fs.writeFileSync(path.join(modules, "index.d.ts"), "export {};\n");
    assert.equal(
      inspect(root, since, false),
      true,
      "a package installed after the read appeared where the backend hears it",
    );
  });

  // 4. Links are judged by their own time, never by their target.
  const linked = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-registered-link-"),
  );
  const target = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-registered-link-target-"),
  );
  fs.writeFileSync(path.join(target, "member.ts"), "export {};\n");
  fs.symlinkSync(target, path.join(linked, "older"), "junction");
  fs.lutimesSync(path.join(linked, "older"), old, old);
  const since4 = Date.now();
  for (const recursive of [true, false])
    assert.equal(
      inspect(linked, since4, recursive),
      false,
      "a link older than the read was read as it is",
    );
  fs.symlinkSync(target, path.join(linked, "newer"), "junction");
  assert.equal(
    inspect(linked, since4, false),
    true,
    "a link added after the read may name anything",
  );

  // 5. A directory that gives no listing.
  const refused = (code: string, since: number | undefined): boolean =>
    registeredDirectoriesMayHoldInputs({
      changedAt: () => 0,
      directories: [linked],
      known: () => false,
      readEntries: () => {
        throw Object.assign(new Error(code), { code });
      },
      readable: () => true,
      recursive: true,
      settled: () => false,
      since,
    });
  assert.equal(refused("ENOENT", since4), false);
  assert.equal(refused("EACCES", since4), true);
  assert.equal(refused("ENOENT", undefined), true);
}
