import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { WatchPaths } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchPaths";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies outermost directory selection keeps the pairwise containment rule
 * and stops at links.
 *
 * Windows watches each outermost directory recursively. Selection moved from a
 * pairwise scan to a per-entry prefix walk (#2013), so it must still drop every
 * nested directory and keep a sibling that only shares a name prefix. The
 * recursive watcher hears nothing behind a link, so a directory reached through
 * one keeps its own watcher (#2230).
 *
 * 1. Create nested, sibling and prefix-sharing directories under one root. Select
 *    the outermost keys with the prefix walk.
 * 2. Compare them with the keys no other entry contains under isPathWithin, and
 *    with the expected spellings.
 * 3. Add directories behind two links, one of them outside the population, and
 *    require exactly the first directory behind each link.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls outermostDirectories on real native directories and asserts the exact selected key sets.
 * @evidence contracts/testing.md#independent-expectations The expected spellings and the links are listed by hand from the created layout, and the pairwise reference uses the separate isPathWithin predicate the selection previously ran.
 * @evidence contracts/testing.md#distinguishing-cases a/b-c shares the a/b name prefix but is a sibling and stays selected; a/b/c and a/b/c/d are nested and drop; disjoint x stays; an insertion order with children before parents is covered. A directory below a linked one drops, one below an unlisted link stays, and an ordinary directory beside a link drops.
 * @evidence contracts/testing.md#execution-ownership Unit test under src/features/watch over TestProject-owned directories with the default native identity context; no watcher, compiler or process starts.
 */
export function test_watch_paths_select_outermost_directories_by_prefix(): void {
  const root = TestProject.tmpdir("ttsc-watch-outermost-");
  const at = (relative: string): string =>
    path.join(root, ...relative.split("/"));
  const relative = ["a/b/c/d", "a/b/c", "a/b-c", "a/b", "x/y", "x", "a/bc/d"];
  for (const directory of relative)
    fs.mkdirSync(at(directory), { recursive: true });
  const identities = createProjectInputPathIdentityContext({
    throwOnRealpathError: false,
  });
  const directories = new Map<string, string>();
  const add = (directory: string): void => {
    const location = at(directory);
    directories.set(WatchPaths.pathKey(location, identities), location);
  };
  relative.forEach(add);
  const spelled = (keys: ReadonlySet<string>): string[] =>
    [...keys].map((key) => directories.get(key)!).sort();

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
  const outermost = ["a/b", "a/b-c", "a/bc/d", "x"].map(at);
  assert.deepEqual(selected, pairwise);
  assert.deepEqual(spelled(selected), [...outermost].sort());

  // Two links below x: the population names one and what lies behind both.
  for (const directory of ["x/linked/deep", "x/unlisted/inner"])
    fs.mkdirSync(at(directory), { recursive: true });
  ["x/linked/deep", "x/linked", "x/unlisted/inner"].forEach(add);
  const links = new Set([at("x/linked"), at("x/unlisted")]);
  assert.deepEqual(
    spelled(
      WatchPaths.outermostDirectories(
        directories,
        identities,
        process.platform,
        (location) => links.has(location),
      ),
    ),
    [...outermost, at("x/linked"), at("x/unlisted/inner")].sort(),
  );
  assert.deepEqual(
    spelled(WatchPaths.outermostDirectories(directories, identities)),
    [...outermost].sort(),
  );
}
