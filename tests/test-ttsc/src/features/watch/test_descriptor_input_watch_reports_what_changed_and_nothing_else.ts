import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DescriptorInputWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/DescriptorInputWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies the files a plugin descriptor named are compared by their state,
 * with one watch per directory and no work for an equal set
 * (samchon/ttsc#3937).
 *
 * One descriptor listed 1,686 files (samchon/ttsc#1782). A watch that opened,
 * looked or read again for each of them after every build would make each build
 * slower than the edit it answers.
 *
 * 1. Follow 200 files of one folder, a file of another and one whose folder is
 *    missing: three watches open. Edit a file without an event and follow the
 *    same names in another order: nothing opens and nothing is looked at. Its
 *    event then reports it.
 * 2. Write a file again with its first bytes: it is reported once, since nothing
 *    read it before. A second equal write is not. Other bytes are.
 * 3. Create an absent file, remove it and create it again: each is reported.
 *    Create the missing folder, then the file in it: the file is reported. An
 *    unrelated name asks nothing.
 * 4. Lose the names of two edits: both are reported. Point a link elsewhere: it is
 *    reported. Write inside a followed folder: it is not.
 * 5. Follow a smaller set: a silent edit of a name that stays is reported, one
 *    that left is not heard, and an empty set closes every watch.
 * 6. Refuse a watch: it is told once. An equal set opens it later and finds the
 *    edit made meanwhile.
 * 7. Leave a folder to the topology: no watch opens, and its events report. Once
 *    it gives the folder up, a watch opens here.
 * 8. Close while an event waits: nothing is reported and no watch stays open.
 * 9. Name a file that changed after its load began: it is reported at once, and
 *    not again when an event with the same bytes follows. A folder and a file
 *    that is gone are not, nor is a name that was followed before
 *    (samchon/ttsc#3903).
 * 10. Let every load leave a new file behind: three loads in a row report one, and
 *     the next do not. A load that names nothing new starts the count again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner compares real files. Only the events, the refusals of the backend and the time of a change are authored.
 * @evidence contracts/testing.md#independent-expectations The case makes each edit itself, and the folders it wrote fix which watches are needed. It names which entries changed late.
 * @evidence contracts/testing.md#distinguishing-cases An owner that looks for an equal set reports the silent edit of step 1 too early, one that reads at registration stays silent in step 2, and one that compares times alone reports the second equal write. Known and unknown names, a present and a missing folder, and a watch of its own and one of the topology stand against each other. An owner without a time misses step 9, and one that trusts it alone never ends step 10.
 * @evidence contracts/testing.md#execution-ownership In-process owners over a test-owned directory. No process, timer or native watch starts.
 */
export async function test_descriptor_input_watch_reports_what_changed_and_nothing_else(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-descriptor-inputs-"),
  );
  const failures = new TestFailureLedger();
  const row = (
    name: string,
    body: (followed: ReturnType<typeof author>) => Promise<void>,
  ): Promise<void> =>
    failures.rowAsync(name, async () => {
      const root = path.join(base, name.replaceAll(" ", "-"));
      fs.mkdirSync(root);
      const followed = author(root);
      try {
        await body(followed);
        assert.deepEqual(followed.errors, []);
      } finally {
        followed.inputs.close();
        assert.deepEqual(followed.active(), [], "a closed owner keeps a watch");
      }
    });

  // 1.
  await row("an equal set", async (followed) => {
    const names = [
      ...Array.from({ length: 200 }, (_, i) => `rules/${i}.json`),
      "package/entry.cjs",
      "later/deep.json",
    ];
    for (const name of names.slice(0, -1)) followed.write(name, "1");
    followed.follow(names);
    const folders = [".", "package", "rules"];
    assert.deepEqual(followed.active(), folders);
    followed.write("rules/7.json", "22");
    followed.follow(names.toReversed());
    assert.deepEqual(await followed.reported(), [], "an equal set looks");
    assert.equal(followed.watches.length, folders.length);
    assert.deepEqual(await followed.hear("rules/7.json"), ["rules/7.json"]);
    assert.deepEqual(await followed.hear("rules/7.json"), [], "told twice");
    assert.equal(followed.watches.length, folders.length);
  });

  // 2.
  await row("equal bytes", async (followed) => {
    followed.write("a.json", "1");
    followed.follow(["a.json"]);
    for (const [bytes, expected, what] of [
      ["1", ["a.json"], "the first write"],
      ["1", [], "an equal write"],
      ["2", ["a.json"], "another content"],
      ["2", [], "the same content again"],
    ] as const) {
      followed.write("a.json", bytes);
      assert.deepEqual(await followed.hear("a.json"), expected, what);
    }
  });

  // 3.
  await row("a missing file", async (followed) => {
    followed.write("present.json", "1");
    followed.follow(["absent.json", "later/deep.json", "present.json"]);
    for (const step of ["it came", "it came back"]) {
      followed.write("absent.json", "1");
      assert.deepEqual(
        await followed.hear("absent.json"),
        ["absent.json"],
        step,
      );
      fs.rmSync(followed.at("absent.json"));
      assert.deepEqual(
        await followed.hear("absent.json"),
        ["absent.json"],
        "it left",
      );
    }
    fs.mkdirSync(followed.at("later"));
    assert.deepEqual(await followed.hear("later"), []);
    assert.deepEqual(followed.active(), [".", "later"]);
    followed.write("later/deep.json", "1");
    assert.deepEqual(await followed.hear("later/deep.json"), [
      "later/deep.json",
    ]);
    // An event that names no input asks nothing, so the silent edit waits.
    followed.write("present.json", "2");
    followed.write("other.json", "1");
    assert.deepEqual(await followed.hear("other.json"), []);
    assert.deepEqual(await followed.hear("present.json"), ["present.json"]);
  });

  // 4.
  await row("lost names", async (followed) => {
    for (const name of ["a.json", "b.json", "c.json", "one/x", "two/x"])
      followed.write(name, "1");
    const link = followed.at("current");
    fs.symlinkSync(followed.at("one"), link, "junction");
    followed.follow(["a.json", "b.json", "c.json", "current", "one"]);
    followed.write("a.json", "22");
    followed.write("b.json", "22");
    for (const watch of [...followed.watches]) watch.listener("rename", null);
    assert.deepEqual(await followed.reported(), ["a.json", "b.json"]);
    fs.unlinkSync(link);
    fs.symlinkSync(followed.at("two"), link, "junction");
    assert.deepEqual(await followed.hear("current"), ["current"]);
    followed.write("one/y", "1");
    assert.deepEqual(await followed.hear("one"), [], "a folder's content");
  });

  // 5.
  await row("another set", async (followed) => {
    for (const name of ["a/stays.json", "a/leaves.json", "b/leaves.json"])
      followed.write(name, "1");
    followed.follow(["a/stays.json", "a/leaves.json", "b/leaves.json"]);
    followed.write("a/stays.json", "22");
    followed.write("a/leaves.json", "22");
    followed.follow(["a/stays.json", "a/new.json"]);
    assert.deepEqual(await followed.reported(), ["a/stays.json"]);
    assert.deepEqual(followed.active(), ["a"]);
    assert.equal(followed.watches.length, 2, "a watch that stays opens again");
    assert.equal(followed.inputs.concerns(followed.at("a/leaves.json")), false);
    assert.deepEqual(await followed.hear("a/leaves.json"), []);
    followed.follow([]);
    assert.deepEqual(followed.active(), []);
  });

  // 6.
  await row("a refused watch", async (followed) => {
    followed.write("denied/a.json", "1");
    followed.write("open/b.json", "1");
    followed.refused.add("denied");
    const names = ["denied/a.json", "open/b.json"];
    followed.follow(names);
    assert.equal(followed.errors.splice(0).length, 1);
    assert.equal(followed.inputs.incomplete, true);
    assert.deepEqual(followed.active(), ["open"]);
    followed.refused.clear();
    followed.write("denied/a.json", "22");
    followed.follow(names);
    assert.equal(followed.inputs.incomplete, false);
    assert.deepEqual(followed.active(), ["denied", "open"]);
    assert.deepEqual(await followed.reported(), ["denied/a.json"]);
  });

  // 7.
  await row("a folder the topology hears", async (followed) => {
    followed.write("src/a.json", "1");
    followed.heard.add("src");
    followed.follow(["src/a.json"]);
    assert.deepEqual(followed.active(), []);
    for (const [name, concerned] of [
      ["src/a.json", true],
      ["src", true],
      ["src/other.json", false],
    ] as const)
      assert.equal(
        followed.inputs.concerns(followed.at(name)),
        concerned,
        name,
      );
    followed.write("src/a.json", "22");
    followed.inputs.hear(followed.at("src/other.json"));
    assert.equal(followed.inputs.pending, false);
    followed.inputs.hear(followed.at("src/a.json"));
    assert.deepEqual(await followed.reported(), ["src/a.json"]);
    followed.write("src/a.json", "333");
    followed.inputs.hear();
    assert.deepEqual(await followed.reported(), ["src/a.json"]);
    followed.inputs.recheck();
    assert.equal(followed.inputs.pending, false, "it is still heard");
    followed.heard.clear();
    followed.write("src/a.json", "4444");
    followed.inputs.recheck();
    assert.deepEqual(await followed.reported(), ["src/a.json"]);
    assert.deepEqual(followed.active(), ["src"]);
  });

  // 8.
  await row("closed", async (followed) => {
    followed.write("a.json", "1");
    followed.follow(["a.json"]);
    followed.write("a.json", "22");
    followed.watches[0]!.listener("change", "a.json");
    assert.equal(followed.inputs.pending, true);
    followed.inputs.close();
    assert.deepEqual(await followed.reported(), []);
  });

  // 9.
  await row("saved while it was loaded", async (followed) => {
    for (const name of ["early.json", "folder/x", "late.json"])
      followed.write(name, "1");
    for (const name of ["folder", "gone.json", "late.json"])
      followed.late.add(name);
    const names = ["early.json", "folder", "gone.json", "late.json"];
    followed.follow(names);
    assert.deepEqual(await followed.reported(), ["late.json"]);
    followed.write("late.json", "1");
    assert.deepEqual(await followed.hear("late.json"), [], "the same bytes");
    followed.late.add("early.json");
    followed.follow(names);
    followed.follow(names.slice(1).concat("early.json", "new.json"));
    assert.deepEqual(await followed.reported(), [], "a name it knew");
    followed.write("late.json", "2");
    assert.deepEqual(await followed.hear("late.json"), ["late.json"]);
  });

  // 10.
  await row("a new file in every load", async (followed) => {
    const load = async (count: number): Promise<number> => {
      const name = `made/${count}.json`;
      followed.write(name, `${count}`);
      followed.late.add(name);
      followed.follow([name]);
      return (await followed.reported()).length;
    };
    const told: number[] = [];
    for (let count = 1; count <= 5; ++count) told.push(await load(count));
    assert.deepEqual(told, [1, 1, 1, 0, 0]);
    followed.follow(["made/5.json"]);
    assert.equal(await load(6), 1, "an equal set ends the row");
  });

  failures.throwIfFailed("the inputs of descriptors are followed wrongly");
}

/** When every load of the case began. */
const LOADED_AT = 5;

/** One owner over a folder, whose files are named relative to it with slashes. */
function author(root: string) {
  const at = (name: string): string => path.join(root, name);
  const nameOf = (location: string): string =>
    path.relative(root, location).split(path.sep).join("/") || ".";
  const changes: string[] = [];
  const errors: unknown[] = [];
  /** The folders the topology hears itself. */
  const heard = new Set<string>();
  /** What changed after the load that names it began. */
  const late = new Set<string>();
  /** The folders the system refuses to watch. */
  const refused = new Set<string>();
  const { open, watches } = authorDirectoryWatches((location) => {
    if (refused.has(nameOf(location))) throw new Error("refused");
  });
  const inputs = new DescriptorInputWatch({
    changedSince: (location, since) => {
      assert.equal(since, LOADED_AT);
      return fs.existsSync(location) && late.has(nameOf(location));
    },
    hears: () => (directory) => heard.has(nameOf(directory)),
    onChange: (location) => changes.push(nameOf(location)),
    onError: (error) => errors.push(error),
    openDirectoryWatch: open,
  });
  /** When the next write is dated, so each one moves its file. */
  let seconds = 1_000_000_000;
  /** What was reported, once whatever waits is decided. */
  const reported = async (): Promise<string[]> => {
    while (inputs.pending)
      await new Promise((resolve) => setImmediate(resolve));
    return changes.splice(0).sort();
  };
  return {
    active: () =>
      watches
        .filter(({ active }) => active)
        .map(({ location }) => nameOf(location))
        .sort(),
    at,
    errors,
    follow: (names: readonly string[]) =>
      inputs.follow(names.map(at), LOADED_AT),
    heard,
    /** Have the watch of the folder name an entry, and take what it reported. */
    hear: (name: string): Promise<string[]> => {
      const location = at(name);
      for (const watch of [...watches])
        if (watch.active && watch.location === path.dirname(location))
          watch.listener("rename", path.basename(location));
      return reported();
    },
    inputs,
    late,
    refused,
    reported,
    watches,
    write: (name: string, bytes: string): void => {
      const location = at(name);
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, bytes);
      fs.utimesSync(location, ++seconds, seconds);
    },
  };
}
