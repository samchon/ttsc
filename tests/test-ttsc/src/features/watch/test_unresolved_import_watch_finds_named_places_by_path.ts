import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { UnresolvedImportPlace } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { UnresolvedImportWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies an event finds the places it names without visiting the others,
 * since a burst of edits hears each one while many imports stay unresolved
 * (samchon/ttsc#3441).
 *
 * 1. Wait at one place of every kind. Name each one, what lies above, beside and
 *    below it, and another spelling of its case: only the named place answers,
 *    and only what can have moved it asks about it.
 * 2. Wait at 200 files and hear 100 unrelated edits: the places are read at most
 *    once. Hear 100 more after a build that left the same imports unresolved:
 *    they are not read again.
 * 3. Replace the places: the former ones answer no longer.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner answers authored events over real files. A counting property shows how often a burst reads the places.
 * @evidence contracts/testing.md#independent-expectations Every row follows from what an event can say: its own entry, or a directory that took along what lies below it. A missing file cannot leave with its directory.
 * @evidence contracts/testing.md#distinguishing-cases Each kind of place; an equal, enclosing, sibling and nested name; a case that only Windows folds; a second burst and replaced places. On the unrepaired code the burst reads every place once per event.
 * @evidence contracts/testing.md#execution-ownership One in-process owner per step over a test-owned directory; no compiler or native watch starts.
 */
export async function test_unresolved_import_watch_finds_named_places_by_path(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unresolved-named-"),
  );
  const at = (...names: string[]): string => path.join(base, ...names);
  for (const directory of ["linked", "pkg", "src"]) fs.mkdirSync(at(directory));
  for (const name of ["index.js", "package.json"])
    fs.writeFileSync(at("pkg", name), "");
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));

  let places: UnresolvedImportPlace[] = [];
  const builds: (string | undefined)[] = [];
  const watch = new UnresolvedImportWatch({
    // The topology hears every directory, so its events are the only ones.
    hears: () => () => true,
    holds: () => false,
    inspect: () => ({ directories: [], holds: false }),
    locate: async () => ({ files: [], places }),
    onAppear: (location) => builds.push(location),
    onError: (error) => {
      throw error;
    },
    openDirectoryWatch: authorDirectoryWatches().open,
  });
  const follow = async (
    imports: string,
    next: UnresolvedImportPlace[],
  ): Promise<void> => {
    places = next;
    watch.follow(imports);
    await turn();
    assert.equal(watch.pending, undefined, "the answer arrived");
  };

  try {
    // 1.
    const manifest = at("pkg", "package.json");
    await follow("a", [
      { kind: "directory", path: at("absent") },
      { kind: "file", path: at("src", "missing.ts") },
      { kind: "found", path: at("pkg", "index.js") },
      { kind: "link", path: at("linked"), target: at("linked") },
      {
        kind: "manifest",
        path: manifest,
        stamp: UnresolvedImportPlace.stamp(manifest),
      },
    ]);
    const folds = process.platform === "win32";
    for (const [location, named, asks] of [
      [at("src", "missing.ts"), true, true],
      [at("pkg", "index.js"), true, true],
      [manifest, true, true],
      // The members can have been found through the same link.
      [at("linked"), false, true],
      [at("pkg"), false, true],
      [base, false, true],
      // What was missing did not leave with its directory.
      [at("src"), false, false],
      [at("absent"), false, false],
      [at("pk"), false, false],
      [at("src", "other.ts"), false, false],
      [at("pkg", "index.js", "below"), false, false],
      [at("src", "MISSING.ts"), folds, folds],
      [at("PKG"), false, folds],
    ] as [string, boolean, boolean][]) {
      const name = path.relative(base, location);
      assert.equal(watch.hear(location), named, `${name}: names a place`);
      assert.equal(watch.pending !== undefined, asks, `${name}: asks`);
      await turn();
    }
    assert.deepEqual(builds, [], "nothing moved");

    // 2.
    let reads = 0;
    const counted = Array.from(
      { length: 200 },
      (_, index): UnresolvedImportPlace => ({
        kind: "file",
        get path() {
          ++reads;
          return at("src", `missing-${index}.ts`);
        },
      }),
    );
    await follow("b", counted);
    const burst = (): number => {
      reads = 0;
      for (let index = 0; index < 100; ++index)
        assert.equal(watch.hear(at("src", `edited-${index}.ts`)), false);
      return reads;
    };
    const first = burst();
    assert.ok(
      first <= counted.length,
      `a burst read ${counted.length} places ${first} times`,
    );
    watch.follow("b");
    assert.equal(burst(), 0, "an equal report kept the places");
    assert.equal(watch.hear(at("src", "missing-199.ts")), true);
    await turn();

    // 3.
    assert.equal(watch.hear(at("src", "missing.ts")), false, "a former place");
    await follow("c", [{ kind: "file", path: at("src", "missing.ts") }]);
    assert.equal(watch.hear(at("src", "missing-199.ts")), false);
    assert.equal(watch.hear(at("src", "missing.ts")), true);
    await turn();
    assert.deepEqual(builds, []);
  } finally {
    watch.close();
  }
  assert.equal(watch.hear(at("src", "missing.ts")), false, "after the close");
}
