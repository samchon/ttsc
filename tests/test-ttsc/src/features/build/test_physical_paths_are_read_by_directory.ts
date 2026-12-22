import assert from "node:assert/strict";
import type { Dirent } from "node:fs";
import path from "node:path";

import { createPhysicalPathReader } from "../../../../../packages/ttsc/src/compiler/internal/build/createPhysicalPathReader";

/**
 * Verifies that the physical paths of a Program's sources cost requests for
 * their directories and links only, and are never guessed.
 *
 * A workspace emit asked the file system once for every source on every save,
 * seconds for a large Program on Windows (samchon/ttsc#2470). A guess would
 * send a linked source through the transforms of the wrong package.
 *
 * 1. Read many files of two directories, one of them a link: one listing and one
 *    resolution each.
 * 2. Read a linked file, one listed in another case, and one that is gone: each is
 *    resolved by itself.
 * 3. Refuse a listing: its files are resolved one by one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader runs over a supplied file system that records every request.
 * @evidence contracts/testing.md#independent-expectations The tree states which name is a link and where it leads.
 * @evidence contracts/testing.md#distinguishing-cases A plain and a linked directory, a plain, a linked, a differently spelled and a missing file, and an unreadable directory.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no file is touched.
 */
export function test_physical_paths_are_read_by_directory(): void {
  const at = (...parts: string[]): string => path.resolve("tree", ...parts);
  const files = Array.from({ length: 100 }, (_, index) => `${index}.ts`);
  const listings: Record<string, [name: string, plain: boolean][]> = {
    [at("src")]: [
      ...files.map((name): [string, boolean] => [name, true]),
      ["linked.ts", false],
      ["Case.ts", true],
    ],
    [at("alias")]: files.map((name) => [name, true]),
  };
  const links: Record<string, string> = {
    [at("alias")]: at("engine"),
    [at("src", "linked.ts")]: at("view", "index.ts"),
    [at("src", "case.ts")]: at("src", "Case.ts"),
    [at("closed", "a.ts")]: at("open", "a.ts"),
  };
  const requests: string[] = [];
  const read = createPhysicalPathReader({
    list: (directory) => {
      requests.push(`list ${path.basename(directory)}`);
      const entries = listings[directory];
      if (entries === undefined) throw new Error("EACCES");
      return entries.map(
        ([name, plain]) => ({ name, isFile: () => plain }) as Dirent,
      );
    },
    resolve: (target) => {
      requests.push(`resolve ${path.basename(target)}`);
      return links[target] ?? target;
    },
  });

  for (const name of files) {
    assert.equal(read(at("src", name)), at("src", name));
    assert.equal(read(at("alias", name)), at("engine", name));
  }
  assert.deepEqual(requests.splice(0), [
    "list src",
    "resolve src",
    "list alias",
    "resolve alias",
  ]);

  assert.equal(read(at("src", "linked.ts")), at("view", "index.ts"));
  assert.equal(read(at("src", "case.ts")), at("src", "Case.ts"));
  assert.equal(read(at("src", "gone.ts")), at("src", "gone.ts"));
  assert.deepEqual(requests.splice(0), [
    "resolve linked.ts",
    "resolve case.ts",
    "resolve gone.ts",
  ]);

  assert.equal(read(at("closed", "a.ts")), at("open", "a.ts"));
  assert.equal(read(at("closed", "b.ts")), at("closed", "b.ts"));
  assert.deepEqual(requests, ["list closed", "resolve a.ts", "resolve b.ts"]);
}
