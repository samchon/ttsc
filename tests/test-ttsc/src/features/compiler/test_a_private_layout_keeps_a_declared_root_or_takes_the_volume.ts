import assert from "node:assert/strict";

import { privateRuntimeRootDir } from "../../../../../packages/ttsc/src/compiler/internal/build/privateRuntimeRootDir";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies that a private layout keeps the root that the project declares and
 * takes the top of its volume without one, because a narrower guess would
 * refuse a source that the project imports from outside.
 *
 * 1. Declare no root, by absence and by a null. A composite project keeps its
 *    folder, as the compiler does.
 * 2. Declare a relative, an absolute and an aliased root. Each stays as it was
 *    spelled, joined to the project where it is relative.
 *
 * @evidence contracts/testing.md#behavioral-verification The production rule answers for each declaration.
 * @evidence contracts/testing.md#independent-expectations Every answer is a literal path of the running platform.
 * @evidence contracts/testing.md#distinguishing-cases The composite project differs from the plain one by a single flag. A share of Windows has a top of its own.
 * @evidence contracts/testing.md#execution-ownership A pure function over literal paths; no path is read.
 */
export function test_a_private_layout_keeps_a_declared_root_or_takes_the_volume(): void {
  const windows = process.platform === "win32";
  const project = windows ? "C:\\fixture\\project" : "/fixture/project";
  const volume = windows ? "C:\\" : "/";
  const absolute = windows ? "D:\\explicit\\source" : "/explicit/source";
  const alias = windows
    ? "C:\\Users\\RUNNER~1\\project\\src"
    : "/tmp/lexical-root-alias/project/src";
  const rows: [string, Parameters<typeof privateRuntimeRootDir>, string][] = [
    // 1. No declared root.
    ["no root", [project, undefined, false], volume],
    ["a root reset by null", [project, null, undefined], volume],
    ["a composite project", [project, undefined, true], project],

    // 2. A declared one.
    [
      "a relative root",
      [project, "src", true],
      windows ? "C:\\fixture\\project\\src" : "/fixture/project/src",
    ],
    ["an absolute root", [project, absolute, false], absolute],
    ["an aliased root", [project, alias, true], alias],
  ];
  if (windows)
    rows.push([
      "a project on a share",
      ["\\\\server\\share\\project", undefined, false],
      "\\\\server\\share\\",
    ]);
  const ledger = new TestFailureLedger();
  for (const [name, args, expected] of rows)
    ledger.row(name, () =>
      assert.equal(privateRuntimeRootDir(...args), expected),
    );
  ledger.throwIfFailed("A private layout took a wrong root");
}
