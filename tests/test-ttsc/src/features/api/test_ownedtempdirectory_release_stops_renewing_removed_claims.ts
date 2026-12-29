import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../../../../packages/ttsc/src/internal/OwnedTempDirectory";
import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies releasing or forgetting an owned temporary directory drops its
 * renewal claim immediately, and non-recursive release preserves non-empty
 * directories without deleting foreign files.
 *
 * `OwnedTempDirectory.create` registers every temporary directory with
 * `RenewedClaim`. A release that omits deregistration leaks every released
 * directory in the process-wide renewal map for up to a day, and a non-empty
 * directory released non-recursively must keep its contents intact.
 *
 * 1. Create and recursively release a directory: it is removed and receives no
 *    renewal write on a future pass.
 * 2. Create a directory with a child file and release it with `recursive: false`:
 *    the child stays intact while the renewal claim is dropped.
 * 3. Create an empty directory and release it with `recursive: false`: it is
 *    removed and receives no renewal write.
 * 4. Create a directory, remove it directly, and call `forget`: it receives no
 *    renewal write.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the production OwnedTempDirectory creator, release, forget and RenewedClaim.renew against real temporary directories.
 * @evidence contracts/testing.md#independent-expectations The authored directories, child file and future timestamp determine filesystem state and zero expected renewal writes.
 * @evidence contracts/testing.md#distinguishing-cases Recursive release contrasts with non-recursive release on both empty and non-empty directories, and forget contrasts with direct release.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over one private temporary folder; removes every created directory and starts no process.
 */
export function test_ownedtempdirectory_release_stops_renewing_removed_claims(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-owned-release-"),
  );
  const day = 24 * 60 * 60 * 1000;
  const future = Date.now() + 2 * day;
  const ledger = new TestFailureLedger();

  const renewalsOf = (targets: readonly string[]): string[] => {
    const renewed: string[] = [];
    RenewedClaim.renew(future, (file) => {
      if (targets.includes(file)) renewed.push(file);
    });
    return renewed;
  };

  ledger.row("recursive release removes directory and claim", () => {
    const dir = OwnedTempDirectory.create("ttsc-rec-", root);
    fs.writeFileSync(path.join(dir, "a.txt"), "hello");
    OwnedTempDirectory.release(dir);
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(renewalsOf([dir]), []);
  });

  ledger.row("non-recursive release preserves non-empty directory", () => {
    const dir = OwnedTempDirectory.create("ttsc-nonrec-full-", root);
    const foreign = path.join(dir, "keep.txt");
    fs.writeFileSync(foreign, "keep");
    OwnedTempDirectory.release(dir, { recursive: false });
    assert.equal(fs.readFileSync(foreign, "utf8"), "keep");
    assert.deepEqual(renewalsOf([dir]), []);
  });

  ledger.row("non-recursive release removes empty directory and claim", () => {
    const dir = OwnedTempDirectory.create("ttsc-nonrec-empty-", root);
    OwnedTempDirectory.release(dir, { recursive: false });
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(renewalsOf([dir]), []);
  });

  ledger.row("forget drops claim without touching filesystem", () => {
    const dir = OwnedTempDirectory.create("ttsc-forget-", root);
    OwnedTempDirectory.forget(dir);
    assert.equal(fs.existsSync(dir), true);
    assert.deepEqual(renewalsOf([dir]), []);
  });

  ledger.throwIfFailed("OwnedTempDirectory release/forget leaked claims");
}
