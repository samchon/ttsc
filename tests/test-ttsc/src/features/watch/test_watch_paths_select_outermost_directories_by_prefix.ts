import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { WatchLinkIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchLinkIndex";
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
 * 4. Repeat the selection, name entries, retarget a link and require that the link
 *    index lists each parent once and asks again only about what was named.
 *    Doubt a directory above a listed one, then release both: each time the
 *    listed one is listed again. Ask about a non-ASCII name and about two names
 *    that differ only in case, and about the root of the volume, which no
 *    directory lists.
 *
 * @evidence contracts/testing.md#behavioral-verification The case calls outermostDirectories and the link index on real native directories and links and asserts the exact selected key sets and filesystem questions.
 * @evidence contracts/testing.md#independent-expectations The expected spellings are listed by hand from the created layout, and the pairwise reference uses the separate isPathWithin predicate the selection previously ran.
 * @evidence contracts/testing.md#distinguishing-cases a/b-c shares the a/b name prefix but is a sibling and stays selected; a/b/c and a/b/c/d are nested and drop; disjoint x stays; an insertion order with children before parents is covered. A directory below a linked one drops, one below an unlisted link stays, and an ordinary directory beside a link drops. A name a listing can spell differently is confirmed by its metadata although nothing marks it, and a link does not answer for a directory whose name differs from it in case.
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
  for (const directory of ["shared/deep", "other/deep", "gone/inner"])
    fs.mkdirSync(at(directory), { recursive: true });
  const link = (target: string, location: string): void =>
    fs.symlinkSync(
      at(target),
      at(location),
      process.platform === "win32" ? "junction" : "dir",
    );
  link("shared", "x/linked");
  link("gone", "x/unlisted");
  ["x/linked/deep", "x/linked", "x/unlisted/inner"].forEach(add);
  const listed: string[] = [];
  const asked: string[] = [];
  const links = new WatchLinkIndex(
    (location) => WatchPaths.pathKey(location, identities),
    (location) => {
      listed.push(location);
      return fs.readdirSync(location, { withFileTypes: true });
    },
    (location) => {
      asked.push(location);
      return fs.lstatSync(location).isSymbolicLink();
    },
  );
  const select = (): string[] =>
    spelled(
      WatchPaths.outermostDirectories(
        directories,
        identities,
        process.platform,
        (location) => links.has(location),
      ),
    );
  const linked = [...outermost, at("x/linked"), at("x/unlisted/inner")].sort();
  assert.deepEqual(select(), linked);
  assert.deepEqual(
    spelled(WatchPaths.outermostDirectories(directories, identities)),
    [...outermost].sort(),
  );
  assert.equal(new Set(listed).size, listed.length, "each parent lists once");
  assert.deepEqual([...asked].sort(), [at("x/linked"), at("x/unlisted")]);

  // Nothing was named, so nothing is asked again.
  listed.length = asked.length = 0;
  links.retain(directories.values());
  assert.deepEqual(links.settle(), []);
  assert.deepEqual(select(), linked);
  assert.deepEqual([listed, asked], [[], []]);

  // A named entry that is still what it was moves nothing.
  links.doubt(at("x/y"));
  assert.deepEqual(links.settle(), []);
  assert.deepEqual([listed, asked], [[], [at("x/y")]]);

  // An ordinary directory takes the place of a link.
  asked.length = 0;
  if (process.platform === "win32") fs.rmdirSync(at("x/unlisted"));
  else fs.unlinkSync(at("x/unlisted"));
  fs.mkdirSync(at("x/unlisted/inner"), { recursive: true });
  links.doubt(at("x/unlisted"));
  assert.equal(links.settle(), undefined, "listings below it were dropped");
  assert.deepEqual(select(), [...outermost, at("x/linked")].sort());
  assert.deepEqual(asked, [at("x/unlisted")]);

  // And a link takes the place of an ordinary directory.
  fs.rmSync(at("x/y"), { recursive: true });
  link("other", "x/y");
  links.doubt(at("x/y"));
  assert.deepEqual(links.settle(), [at("x/y")]);
  assert.deepEqual(select(), [...outermost, at("x/linked"), at("x/y")].sort());

  // A doubted directory takes the listings below it along, and one no watched
  // directory needs is listed again when it is asked about.
  const deep = at("x/linked/deep");
  links.settle();
  assert.equal(links.has(deep), false);
  listed.length = 0;
  const leaf = path.join(deep, "leaf");
  assert.deepEqual([links.has(leaf), links.has(leaf)], [false, false]);
  assert.deepEqual(listed, [deep]);
  links.doubt(at("x/linked"));
  assert.equal(links.settle(), undefined);
  assert.equal(links.has(leaf), false);
  assert.deepEqual(listed, [deep, deep]);
  links.retain([deep]);
  links.has(leaf);
  assert.deepEqual(listed, [deep, deep], "a watched directory is kept");
  links.retain([]);
  links.has(leaf);
  assert.deepEqual(listed, [deep, deep, deep]);

  listed.length = 0;
  assert.equal(links.has(path.parse(root).root), false);
  assert.deepEqual(listed, []);

  // A name the listing can spell differently is asked about itself, once.
  asked.length = 0;
  const accented = at("x/caf\u00e9");
  fs.mkdirSync(accented);
  assert.deepEqual([links.has(accented), links.has(accented)], [false, false]);
  assert.deepEqual(asked, [accented]);

  // Two entries that differ only in case are two answers where the keys say so.
  const cased = new WatchLinkIndex(
    (location) => location,
    () => [
      { isSymbolicLink: () => true, name: "Data" },
      { isSymbolicLink: () => false, name: "data" },
    ],
    () => true,
  );
  assert.deepEqual(
    [cased.has(at("Data")), cased.has(at("data"))],
    [true, false],
  );
}
