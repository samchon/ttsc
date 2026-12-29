import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { isMissingPathError } from "../../../../../packages/ttsc/src/system/path/isMissingPathError";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies only an error that proves the absence of a path counts as one.
 *
 * Some twenty copies held this rule, and some of them knew one code of the two.
 * Those gave another answer on POSIX than on Windows for a path below a regular
 * file (samchon/ttsc#3600).
 *
 * 1. Ask the system for an absent name, for a name below a regular file and for
 *    the entries of a directory below an absent one.
 * 2. Pass the refusals of a system, and an error made in another realm.
 * 3. Pass thrown values that are no error of the system.
 *
 * @evidence contracts/testing.md#behavioral-verification The errors of the first step come from real file operations of the machine that runs the case.
 * @evidence contracts/testing.md#independent-expectations Whether each path exists is known from the authored tree.
 * @evidence contracts/testing.md#distinguishing-cases A rule with one code fails below a regular file on POSIX. One that asks for an instance of Error fails for another realm, and one that takes every failure for absence fails for each refusal.
 * @evidence contracts/testing.md#execution-ownership A unit of one function over a folder of its own.
 */
export function test_a_missing_path_is_told_from_a_refused_one(): void {
  const root = TestProject.tmpdir("ttsc-missing-path-");
  const file = path.join(root, "file");
  fs.writeFileSync(file, "");
  const thrown = (operation: () => unknown): unknown => {
    try {
      operation();
    } catch (error) {
      return error;
    }
    return assert.fail("the operation succeeded");
  };
  const ledger = new TestFailureLedger();
  const row = (name: string, error: unknown, expected: boolean): void =>
    ledger.row(name, () => assert.equal(isMissingPathError(error), expected));

  row(
    "an absent name",
    thrown(() => fs.readFileSync(path.join(root, "absent"))),
    true,
  );
  row(
    "a name below a regular file",
    thrown(() => fs.lstatSync(path.join(file, "name"))),
    true,
  );
  row(
    "a directory below an absent one",
    thrown(() => fs.readdirSync(path.join(root, "absent", "directory"))),
    true,
  );

  for (const code of ["EACCES", "EPERM", "EBUSY", "ELOOP", "EIO"])
    row(code, Object.assign(new Error(code), { code }), false);
  row(
    "an error of another realm",
    vm.runInNewContext("Object.assign(new Error('gone'), { code: 'ENOTDIR' })"),
    true,
  );

  for (const value of [undefined, null, "ENOENT", new Error("ENOENT")])
    row(`the value ${String(value)}`, value, false);
  ledger.throwIfFailed("a missing path was told wrong");
}
