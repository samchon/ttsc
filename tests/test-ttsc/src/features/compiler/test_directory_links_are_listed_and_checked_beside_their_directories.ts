import assert from "node:assert/strict";
import type fs from "node:fs";

import { isCompilerDirectoryLinkList } from "../../../../../packages/ttsc/src/compiler/internal/input/isCompilerDirectoryLinkList";
import { listCompilerEntries } from "../../../../../packages/ttsc/src/compiler/internal/input/listCompilerEntries";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a link counts as what it leads to, and a link to a directory twice.
 *
 * The compiler visits a linked directory as a directory, but only the list of
 * links tells a watch that its content lies elsewhere. That list is always an
 * ordered part of the directories.
 *
 * 1. List a directory with links to each kind of target, a broken link and a
 *    socket.
 * 2. Accept lists of links that are an ordered part, and refuse all others.
 *
 * @evidence contracts/testing.md#behavioral-verification The production listing and the production check run over supplied entries and lists.
 * @evidence contracts/testing.md#independent-expectations The entries name their own kind, and the refused lists each break one stated condition.
 * @evidence contracts/testing.md#distinguishing-cases A link to a directory, to a file, to a socket and to nothing differ. So do a list out of order, a longer list, a foreign name and no list.
 * @evidence contracts/testing.md#execution-ownership In-process calls over an authored filesystem.
 */
export function test_directory_links_are_listed_and_checked_beside_their_directories(): void {
  const links = new Map([
    ["z-linked", "directory"],
    ["b-linked", "directory"],
    ["linked.ts", "file"],
    ["linked.sock", "socket"],
  ]);
  const entry = (name: string, kind: string) =>
    ({
      isDirectory: () => kind === "directory",
      isFile: () => kind === "file",
      isSymbolicLink: () => kind === "link",
      name,
    }) as fs.Dirent;
  const followed: string[] = [];
  const directoryLinks: string[] = [];
  const listed = listCompilerEntries(
    "/authored",
    {
      platform: "linux",
      readdir: () => [
        ...[...links.keys(), "broken"].map((name) => entry(name, "link")),
        entry("own", "directory"),
        entry("own.ts", "file"),
        entry("own.sock", "socket"),
      ],
      stat: (file) => {
        followed.push(file);
        const kind = links.get(file.slice("/authored/".length));
        if (kind === undefined) throw new Error("ENOENT");
        return {
          isDirectory: () => kind === "directory",
          isFile: () => kind === "file",
        } as fs.Stats;
      },
    },
    directoryLinks,
  );
  assert.deepEqual(listed, {
    directories: ["b-linked", "own", "z-linked"],
    files: ["linked.ts", "own.ts"],
  });
  assert.deepEqual(directoryLinks, ["b-linked", "z-linked"]);
  assert.deepEqual(followed, [
    "/authored/z-linked",
    "/authored/b-linked",
    "/authored/linked.ts",
    "/authored/linked.sock",
    "/authored/broken",
  ]);

  const directories = ["a", "b", "c"];
  const ledger = new TestFailureLedger();
  for (const [value, expected] of [
    [[], true],
    [["b"], true],
    [["a", "c"], true],
    [["a", "b", "c"], true],
    [["c", "a"], false],
    [["b", "b"], false],
    [["d"], false],
    [["a", "b", "c", "c"], false],
    [undefined, false],
    ["a", false],
    [{ 0: "a", length: 1 }, false],
  ] as const)
    ledger.row(JSON.stringify(value) ?? "undefined", () =>
      assert.equal(isCompilerDirectoryLinkList(directories, value), expected),
    );
  ledger.throwIfFailed("lists of directory links");
}
