import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { WatchLinkIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchLinkIndex";
import { WatchPaths } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchPaths";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch learns which entries are links from one listing of each
 * directory, and asks again only about an entry that an event named.
 *
 * A program names thousands of entries, and almost none is a link. An old
 * answer about one leaves the files behind it without a watch (#2230).
 *
 * 1. Ask about entries beside and behind two links: each directory is listed once,
 *    and only the links are confirmed. Ask again: nothing is read.
 * 2. Name an entry that is still what it was, one that is a link no more, and one
 *    that became a link: only the named entry is asked about.
 * 3. Doubt a directory above a listed one, then release both: each time the listed
 *    one is listed again. Keep it as a watched one: it is not.
 * 4. Ask about the root of the volume, a name with an accent, and two names that
 *    differ only in letter case.
 *
 * @evidence contracts/testing.md#behavioral-verification The production index answers for real directories and links, and the case records every listing and every question about one entry.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes which entries are links, and each expected listing and question is written by hand.
 * @evidence contracts/testing.md#distinguishing-cases A named entry stands beside those that nobody named. A name that a listing can spell differently is confirmed although nothing marks it, and a link does not answer for a directory whose name differs from it in case.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary tree; no watcher, compiler or process starts.
 */
export function test_watch_link_index_asks_again_only_about_what_was_named(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsc-watch-links-");
  const at = (relative: string): string =>
    path.join(root, ...relative.split("/"));
  for (const directory of ["x/y", "shared/deep", "other/deep", "gone/inner"])
    fs.mkdirSync(at(directory), { recursive: true });
  const link = (target: string, location: string): void =>
    fs.symlinkSync(at(target), at(location), "junction");
  link("shared", "x/linked");
  link("gone", "x/unlisted");
  const identities = createProjectInputPathIdentityContext({
    throwOnRealpathError: false,
  });
  /** An index that records what it reads, in order. */
  const open = () => {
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
    return { asked, links, listed };
  };

  ledger.row("the root of the volume", () => {
    const { links, listed } = open();
    assert.equal(links.has(path.parse(root).root), false);
    assert.deepEqual(listed, [], "no directory lists it");
  });
  ledger.row("a name that a listing can spell differently", () => {
    const { asked, links } = open();
    const accented = at("x/caf\u00e9");
    fs.mkdirSync(accented);
    assert.deepEqual(
      [links.has(accented), links.has(accented)],
      [false, false],
    );
    assert.deepEqual(asked, [accented], "it is asked about itself, once");
  });
  ledger.row("two names that differ only in letter case", () => {
    const links = new WatchLinkIndex(
      (location) => location,
      () => [
        { isSymbolicLink: () => true, name: "Data" },
        { isSymbolicLink: () => false, name: "data" },
      ],
      () => true,
    );
    assert.deepEqual(
      [links.has(at("Data")), links.has(at("data"))],
      [true, false],
    );
  });
  ledger.row("events", () => {
    const { asked, links, listed } = open();
    const names = [
      "x/y",
      "x/linked",
      "x/linked/deep",
      "x/unlisted",
      "x/unlisted/inner",
    ];
    const linked = (): string[] => names.filter((name) => links.has(at(name)));
    assert.deepEqual(linked(), ["x/linked", "x/unlisted"]);
    assert.deepEqual(listed, ["x", "x/linked", "x/unlisted"].map(at));
    assert.deepEqual(asked, ["x/linked", "x/unlisted"].map(at));

    // Nothing was named, so nothing is asked again.
    listed.length = asked.length = 0;
    links.retain(names.map(at));
    assert.deepEqual(links.settle(), []);
    assert.deepEqual(linked(), ["x/linked", "x/unlisted"]);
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
    assert.deepEqual(linked(), ["x/linked"]);
    assert.deepEqual(asked, [at("x/unlisted")]);

    // And a link takes the place of an ordinary directory.
    fs.rmSync(at("x/y"), { recursive: true });
    link("other", "x/y");
    links.doubt(at("x/y"));
    assert.deepEqual(links.settle(), [at("x/y")]);
    assert.deepEqual(linked(), ["x/y", "x/linked"]);

    // A doubted directory takes the listings below it along, and one no watched
    // directory needs is listed again when it is asked about.
    const deep = at("x/linked/deep");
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
  });
  ledger.throwIfFailed("the watch lost which entries are links");
}
