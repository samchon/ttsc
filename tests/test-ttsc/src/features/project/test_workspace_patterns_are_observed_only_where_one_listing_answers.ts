import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { PnpmWorkspace } from "../../../../../packages/ttsc/src/internal/PnpmWorkspace";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies which package patterns of a workspace can be observed by a complete
 * listing of the directories that they name.
 *
 * A watch trusts such a listing to tell it of every new package. A partial one
 * would hide a package that appears where nobody looked.
 *
 * 1. Lay out a workspace with an empty `packages` directory.
 * 2. Ask for each shape of pattern, and compare the listed directories with their
 *    states, or require the refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader observes a real directory, and its entries are compared.
 * @evidence contracts/testing.md#independent-expectations The state of the empty directory is a digest that node:crypto computes from its path. The other answers follow from which directories a pattern can reach.
 * @evidence contracts/testing.md#distinguishing-cases A terminal alternation has a bounded listing, and no pattern has an empty one. A recursive pattern and a leading negation must not supply a partial one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. No process or watch starts.
 */
export function test_workspace_patterns_are_observed_only_where_one_listing_answers(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-patterns-"),
  );
  const packages = path.join(root, "packages");
  fs.mkdirSync(packages);
  const empty = crypto
    .createHash("sha256")
    .update(packages + "\0")
    .digest("hex");
  const ledger = new TestFailureLedger();
  for (const [name, patterns, expected] of [
    [
      "a terminal alternation",
      ["packages/@(new|old)"],
      { [packages]: `entries:${empty}` },
    ],
    ["a recursive pattern", ["packages/**"], undefined],
    ["a leading negation", ["packages", "!(legacy)"], undefined],
    ["no pattern", [], {}],
  ] as const)
    ledger.row(name, () => {
      const inputs = PnpmWorkspace.discoveryInputs(root, patterns);
      if (expected === undefined) return assert.equal(inputs, null);
      assert.ok(inputs, "the listing is refused");
      // The reader keys its record by paths, so it has no prototype.
      assert.deepEqual({ ...inputs.entries }, expected);
    });
  ledger.throwIfFailed("a listing answers for the wrong patterns");
}
