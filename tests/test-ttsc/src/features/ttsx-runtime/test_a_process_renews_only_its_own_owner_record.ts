import assert from "node:assert/strict";
import path from "node:path";

import { RenewedClaim } from "../../../../../packages/ttsc/src/internal/RenewedClaim";
import { ProcessOwnedDirectory } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessOwnedDirectory";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a process renews its own owner record until it gives the directory
 * up, and never the record of another process.
 *
 * Another machine takes a record that nobody renews for the sign of an ended
 * owner (samchon/ttsc#2245). A record renewed for an ended process would keep
 * its directory for good.
 *
 * 1. Record another process as the owner, and let two days pass.
 * 2. Record this process beside it, let two days pass, and require its record
 *    alone.
 * 3. Give the directory up, and require no renewal.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls admit and relinquish of the actual ProcessOwnedDirectory and the renewal round of RenewedClaim, and reads the files that the round touches.
 * @evidence contracts/testing.md#independent-expectations The one expected file is named by the pid of this process in the authored directory.
 * @evidence contracts/testing.md#distinguishing-cases The record of another process, the own one and the own one after its end differ, for a plainly and for a guardedly written record.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over its own directory; it supplies the time, so no timer runs and no process starts.
 */
export function test_a_process_renews_only_its_own_owner_record(): void {
  const directory = TestProject.physicalPath(
    TestProject.tmpdir("owner-renewal-"),
  );
  let now = Date.now();
  const renewed = (): string[] => {
    const files: string[] = [];
    now += 2 * 24 * 60 * 60 * 1000;
    RenewedClaim.renew(now, (file) => files.push(file));
    // Other cases of this process may hold directories of their own.
    return files.filter((file) => path.dirname(file) === directory);
  };
  for (const canChange of [undefined, () => true]) {
    ProcessOwnedDirectory.admit(directory, process.ppid, canChange);
    assert.deepEqual(renewed(), []);
    ProcessOwnedDirectory.admit(directory, process.pid, canChange);
    assert.deepEqual(renewed(), [
      path.join(directory, `owner-${process.pid}.json`),
    ]);
    ProcessOwnedDirectory.relinquish(directory);
    assert.deepEqual(renewed(), []);
  }
}
