import assert from "node:assert/strict";
import path from "node:path";

import { primeCompilerMembership } from "../../../../../packages/unplugin/src/core/transform/generation/primeCompilerMembership";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the membership an earlier compile reported is used only while the
 * config still reads as it did then.
 *
 * The report saves the first walk of the next compile. After an edit of the
 * config it would exclude the wrong directory or miss new kinds of files.
 *
 * 1. Record a report beside the config it was made for, and prime that config.
 * 2. Change the output directory, then only an admitted extension.
 * 3. Assert each changed config keeps its own policy.
 *
 * @evidence contracts/testing.md#behavioral-verification primeCompilerMembership runs over policies read from real configs.
 * @evidence contracts/testing.md#independent-expectations The report names extensions and a directory that no config of the test holds, so its use shows in the answer.
 * @evidence contracts/testing.md#distinguishing-cases The unchanged config against two edits, one of which leaves the output directory as it was.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary config. No compiler runs.
 */
export function test_a_learned_membership_stands_only_for_its_config(): void {
  const root = TestProject.tmpdir("ttsc-membership-hint-");
  const read = (compilerOptions: object) => {
    TestProject.writeFiles(root, {
      "tsconfig.json": JSON.stringify({ compilerOptions }),
    });
    return readProjectMembershipPolicy(path.join(root, "tsconfig.json"));
  };
  const { basis } = primeCompilerMembership(read({ outDir: "old" }));
  const hint = {
    basis,
    report: {
      inputExtensions: [".ts", ".sql"],
      outDir: path.join(root, "cli"),
      declarationDir: null,
    },
  };
  const ledger = new TestFailureLedger();
  ledger.row("the same config", () => {
    const primed = primeCompilerMembership(read({ outDir: "old" }), hint);
    assert.equal(primed.basis, basis);
    assert.deepEqual(primed.policy.inputExtensions, [".ts", ".sql"]);
  });
  for (const options of [
    { outDir: "new" },
    { outDir: "old", resolveJsonModule: false },
  ])
    ledger.row(JSON.stringify(options), () => {
      const changed = read(options);
      const primed = primeCompilerMembership(changed, hint);
      assert.notEqual(primed.basis, basis);
      assert.equal(primed.policy, changed);
    });
  ledger.throwIfFailed("the use of a learned membership");
}
