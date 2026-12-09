import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { WatchPaths } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchPaths";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies outermost directory selection keeps the pairwise containment rule.
 *
 * Windows watches each outermost directory recursively. Selection moved from a
 * pairwise scan to a per-entry prefix walk (#2013), so it must still drop every
 * nested directory and keep a sibling that only shares a name prefix.
 *
 * 1. Create nested, sibling and prefix-sharing directories under one root.
 * 2. Select the outermost keys with the prefix walk.
 * 3. Compare them with the keys no other entry contains under isPathWithin, and
 *    with the expected spellings.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls outermostDirectories on real native directories and asserts the exact selected key set.
 * @evidence contracts/testing.md#independent-expectations The expected spellings are listed by hand from the created layout, and the pairwise reference uses the separate isPathWithin predicate the selection previously ran.
 * @evidence contracts/testing.md#distinguishing-cases a/b-c shares the a/b name prefix but is a sibling and stays selected; a/b/c and a/b/c/d are nested and drop; disjoint x stays; an insertion order with children before parents is covered.
 * @evidence contracts/testing.md#execution-ownership Unit test under src/features/watch over TestProject-owned directories with the default native identity context; no watcher, compiler or process starts.
 */
export function test_watch_paths_select_outermost_directories_by_prefix(): void {
  const root = TestProject.tmpdir("ttsc-watch-outermost-");
  const relative = ["a/b/c/d", "a/b/c", "a/b-c", "a/b", "x/y", "x", "a/bc/d"];
  for (const directory of relative)
    fs.mkdirSync(path.join(root, ...directory.split("/")), { recursive: true });
  const identities = createProjectInputPathIdentityContext({
    throwOnRealpathError: false,
  });
  const directories = new Map<string, string>();
  for (const directory of relative) {
    const location = path.join(root, ...directory.split("/"));
    directories.set(WatchPaths.pathKey(location, identities), location);
  }

  const selected = WatchPaths.outermostDirectories(directories, identities);

  const pairwise = new Set(
    [...directories]
      .filter(
        ([key, location]) =>
          ![...directories].some(
            ([candidateKey, candidate]) =>
              candidateKey !== key &&
              WatchPaths.isPathWithin(candidate, location, identities),
          ),
      )
      .map(([key]) => key),
  );
  assert.deepEqual(selected, pairwise);
  assert.deepEqual(
    [...selected].map((key) => directories.get(key)).sort(),
    ["a/b", "a/b-c", "a/bc/d", "x"]
      .map((directory) => path.join(root, ...directory.split("/")))
      .sort(),
  );
}
