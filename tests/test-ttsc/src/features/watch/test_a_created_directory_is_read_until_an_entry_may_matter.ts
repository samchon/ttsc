import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { inspectCreatedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/inspectCreatedDirectory";
import { TestProject } from "../../../../utils/src/TestProject";
import { crowdDirectory } from "../../internal/crowdDirectory";

/**
 * Verifies a directory that appeared costs a listing only when something in it
 * may join the Program (samchon/ttsc#1973).
 *
 * Its entries were announced to nobody. An answer that is too narrow loses a
 * source, and one that is too wide lists the project for every cache a tool
 * makes.
 *
 * 1. Read trees of directories and files no compiler reads: none holds an input,
 *    and every directory comes back to be watched.
 * 2. Add one entry that may matter, deep in such a tree: a source, a suffix of a
 *    content mapper, an extension of a member, or a link.
 * 3. Refuse the listing of a deeper directory: one that is gone holds nothing, and
 *    one that cannot be read may hold anything.
 * 4. Fill a directory to the bound, then past it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production walk reads test-owned directories; its answer and the directories it returns are compared.
 * @evidence contracts/testing.md#independent-expectations The test writes every entry, so it knows which one the compiler can read. The bound of 1,024 entries is the documented one.
 * @evidence contracts/testing.md#distinguishing-cases The same tree stands without and with each entry that matters, a mapped suffix with and without its mapper, a vanished directory beside an unreadable one, and 1,024 entries beside 1,025.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned folders; refused listings and the crowd are injected, and no watcher or compiler starts.
 */
export function test_a_created_directory_is_read_until_an_entry_may_matter(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-created-directory-"),
  );
  const deep = path.join(root, "cache", "deep");
  const none: ReadonlySet<string> = new Set();
  const directories = [root, path.dirname(deep), deep].sort();
  const inspect = (
    ...rest: [
      extensions?: ReadonlySet<string>,
      mapped?: readonly string[],
      readEntries?: (directory: string) => fs.Dirent[],
    ]
  ) => {
    const [extensions = none, mapped, readEntries] = rest;
    const answer = inspectCreatedDirectory(
      root,
      extensions,
      mapped,
      readEntries,
    );
    return { ...answer, directories: [...answer.directories].sort() };
  };

  // 1.
  fs.mkdirSync(deep, { recursive: true });
  assert.deepEqual(inspect(), { directories, holds: false });
  fs.writeFileSync(path.join(deep, "run.log"), "");
  fs.writeFileSync(path.join(root, "LICENSE"), "");
  assert.deepEqual(inspect(), { directories, holds: false });

  // 2.
  for (const [name, extensions, mapped] of [
    ["page.VUE", new Set([".vue"]), []],
    ["page.view.html", none, [".view.html"]],
    ["source.ts", none, []],
    ["package.json", none, []],
  ] as const) {
    const file = path.join(deep, name);
    fs.writeFileSync(file, "");
    assert.equal(inspect(extensions, mapped).holds, true, name);
    if (extensions !== none || mapped.length !== 0)
      assert.equal(inspect().holds, false, `${name} by its name alone`);
    fs.rmSync(file);
  }
  const target = TestProject.tmpdir("ttsc-watch-created-target-");
  const link = path.join(deep, "link");
  fs.symlinkSync(target, link, "junction");
  assert.equal(inspect().holds, true, "nobody walks what a link leads to");
  fs.rmSync(link, { recursive: true });

  // 3.
  for (const [code, holds] of [
    ["ENOENT", false],
    ["EACCES", true],
  ] as const) {
    const answer = inspect(none, [], (directory) => {
      if (directory === deep) throw Object.assign(new Error(code), { code });
      return fs.readdirSync(directory, { withFileTypes: true });
    });
    assert.equal(answer.holds, holds, code);
    assert.equal(answer.directories.includes(deep), false);
  }

  // 4. The tree holds four entries besides the crowd.
  for (const [count, holds] of [
    [1_020, false],
    [1_021, true],
  ] as const) {
    const view = crowdDirectory();
    view.add(path.join(deep, "run.log"), count);
    assert.equal(inspect(none, [], view.readEntries).holds, holds, `${count}`);
  }
}
