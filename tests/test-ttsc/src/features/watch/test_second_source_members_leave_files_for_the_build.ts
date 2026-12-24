import assert from "node:assert/strict";
import path from "node:path";

import { secondSourceMembers } from "../../../../../packages/ttsc/src/launcher/internal/watch/secondSourceMembers";

/**
 * Verifies the watches of single files stay few enough for a build to open its
 * own files.
 *
 * Without the `fsevents` package, each member of the Program held one open
 * file. A project of ten thousand members reached the limit of the process, and
 * its builds failed (samchon/ttsc#2962).
 *
 * 1. Select from installed and own files: the installed ones are left out, and a
 *    name that only contains `node_modules` is not one of them.
 * 2. Select with a limit of one: the first own file is taken, though an installed
 *    one stands before it.
 * 3. Select from 10,000 own files: 4,096 are taken.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual selection runs over authored members, and its entries are compared.
 * @evidence contracts/testing.md#independent-expectations The authored paths fix which files are installed, and the limit is the number the guide states.
 * @evidence contracts/testing.md#distinguishing-cases An installed file against one of a similar name, and a population below and above the limit.
 * @evidence contracts/testing.md#execution-ownership This source unit reads no file and opens no watch.
 */
export const test_second_source_members_leave_files_for_the_build =
  (): void => {
    const root = path.resolve("second-source");
    const members = (...names: string[]): Map<string, string> =>
      new Map(names.map((name) => [`key of ${name}`, path.join(root, name)]));
    const installed = path.join("node_modules", "pkg", "index.d.ts");
    const similar = path.join("node_modules.d", "index.d.ts");
    const main = path.join("src", "main.ts");

    // 1.
    const all = members(installed, similar, main);
    assert.deepEqual(secondSourceMembers(all), members(similar, main));

    // 2.
    assert.deepEqual(secondSourceMembers(all, 1), members(similar));

    // 3.
    const large = members(
      ...Array.from({ length: 10_000 }, (_, index) => `${index}.ts`),
    );
    assert.equal(secondSourceMembers(large).size, 4_096);
  };
