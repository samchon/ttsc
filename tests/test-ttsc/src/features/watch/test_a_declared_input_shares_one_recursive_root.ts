import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProjectInputWatchRules } from "../../../../../packages/ttsc/src/launcher/internal/watch/ProjectInputWatchRules";
import { projectInputActiveWatchDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputActiveWatchDirectories";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the declared inputs of a project are heard from as few directories
 * as cover them, whether or not their own directories exist.
 *
 * Each recursive watch is a handle of the system. One for every declared file
 * would open thousands, and a missing directory cannot be watched at all.
 *
 * 1. Ask where a missing file is heard from: the project for one inside it, and
 *    the nearest directory that exists for one outside.
 * 2. Select among several directories: one below another drops, in both orders,
 *    and one alone or beside another stays.
 *
 * @evidence contracts/testing.md#behavioral-verification The two production rules answer over real directories.
 * @evidence contracts/testing.md#independent-expectations The unit creates the directories and writes the expected ones by hand.
 * @evidence contracts/testing.md#distinguishing-cases A directory below another stands beside one that only shares the beginning of its name, and an input inside the project beside one outside.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary directories; no topology or watcher starts.
 */
export function test_a_declared_input_shares_one_recursive_root(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-declared-project-"),
  );
  const outside = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-declared-outside-"),
  );
  const inner = path.join(outside, "a");
  const prefixed = path.join(outside, "a-b");
  const below = path.join(inner, "b");
  for (const directory of [below, prefixed])
    fs.mkdirSync(directory, { recursive: true });

  for (const [name, file, expected] of [
    ["inside", path.join(root, "docs", "nested", "missing.md"), root],
    ["outside", path.join(outside, "missing", "nested", "one.md"), outside],
  ] as const)
    ledger.row(`a missing file ${name} the project`, () =>
      assert.equal(
        ProjectInputWatchRules.projectInputRecursiveWatchRoot(
          path.dirname(file),
          root,
        ),
        expected,
      ),
    );
  for (const [name, directories, expected] of [
    ["an upper one first", [outside, inner], [outside]],
    ["a lower one first", [below, inner], [inner]],
    ["one alone", [inner], [inner]],
    ["two side by side", [inner, prefixed], [inner, prefixed]],
  ] as const)
    ledger.row(name, () =>
      assert.deepEqual(
        projectInputActiveWatchDirectories(directories),
        expected,
      ),
    );
  ledger.throwIfFailed("a declared input got the wrong directory");
}
