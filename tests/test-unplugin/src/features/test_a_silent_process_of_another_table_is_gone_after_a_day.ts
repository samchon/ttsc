import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessIdentity } from "../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { processIsGone } from "../../../../packages/unplugin/src/core/transform/utils/processIsGone";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies what a process of another process table left counts as given up
 * after a day without a write, and that age decides for no other process.
 *
 * A wrong "gone" takes the storage of a live process. One in another container
 * that shares the volume cannot be asked, so its last write is the only sign
 * (samchon/ttsc#2521).
 *
 * 1. Judge a name of another table by what it left: fresh, old, missing.
 * 2. Judge this process, an ended one and a text that is no name, each with the
 *    age that would give the other answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The production predicate runs over real files and the running system.
 * @evidence contracts/testing.md#independent-expectations The ages lie an hour on both sides of the documented day, and the expected column is written by hand.
 * @evidence contracts/testing.md#distinguishing-cases A rule without an age fails the old row, one that takes an unreadable age for an old one fails the missing row, and one that asks the age about a process of this table fails its rows.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. No process runs. The name itself is judged by the unit of `ProcessIdentity`.
 */
export function test_a_silent_process_of_another_table_is_gone_after_a_day(): void {
  const ledger = new TestFailureLedger();
  const directory = TestProject.tmpdir("ttsc-unplugin-owner-");
  const left = (name: string, hours: number): string => {
    const file = path.join(directory, name);
    fs.writeFileSync(file, "");
    const written = new Date(Date.now() - hours * 3_600_000);
    fs.utimesSync(file, written, written);
    return file;
  };
  const fresh = left("fresh", 23);
  const old = left("old", 25);
  const elsewhere = ProcessIdentity.name({
    hostname: "elsewhere",
    pid: process.pid,
    scope: "another table",
  });
  for (const [title, owner, file, gone] of [
    // 1.
    ["another table, fresh", elsewhere, fresh, false],
    ["another table, old", elsewhere, old, true],
    ["another table, missing", elsewhere, path.join(directory, "none"), false],
    // 2. No system gives out an id as large as the ended one.
    ["this process, old", ProcessIdentity.name(), old, false],
    ["an ended process, fresh", String(0x7fffffff), fresh, true],
    ["no name, old", "41-abc", old, false],
  ] as const)
    ledger.row(title, () => assert.equal(processIsGone(owner, file), gone));
  ledger.throwIfFailed("what a process left was misjudged");
}
