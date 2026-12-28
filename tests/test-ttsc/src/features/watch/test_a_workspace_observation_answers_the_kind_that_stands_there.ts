import assert from "node:assert/strict";
import path from "node:path";

import { observeWorkspaceInput } from "../../../../../packages/ttsc/src/compiler/internal/build/observeWorkspaceInput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an observation that asks for a listing or a digest answers the kind
 * of the path when something else stands there.
 *
 * Systems word the error for a path below a regular file differently. An answer
 * that followed the error would differ from the recorded one, and a watch would
 * build again although nothing changed (samchon/ttsc#3600, samchon/ttsc#3903).
 *
 * 1. Ask for the listing of a regular file, of a path below it and of a path that
 *    does not exist.
 * 2. Ask for the digest of a directory, and then for its kind.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observer reads real entries.
 * @evidence contracts/testing.md#independent-expectations The unit lays out each entry and names its kind by hand.
 * @evidence contracts/testing.md#distinguishing-cases A regular file, a path that it blocks and an absent one for a listing; a directory for a digest and for its kind.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a folder of its own; no process or watcher starts.
 */
export function test_a_workspace_observation_answers_the_kind_that_stands_there(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      blocked: "a file where a directory could stand",
      "packages/one/package.json": "{}\n",
    }),
  );
  const ledger = new TestFailureLedger();
  for (const [name, file, asked, expected] of [
    ["the listing of a file", "blocked", "entries:0", "file"],
    ["a listing below a file", "blocked/package.json", "entries:0", "missing"],
    ["the listing of nothing", "absent", "entries:0", "missing"],
    // A plugin load can name a folder, or a link to one, beside its files.
    ["the digest of a folder", "packages", "sha256:", "directory"],
    ["the kind of a folder", "packages", "directory", "directory"],
  ] as const)
    ledger.row(name, () =>
      assert.equal(
        observeWorkspaceInput(path.join(root, ...file.split("/")), asked),
        expected,
      ),
    );
  ledger.throwIfFailed("an observation missed what stands there");
}
