import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../../../packages/ttsc/src/internal/LockHolder";
import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a lock's owner counts as ended only on evidence, whatever state its
 * holder file and its lock folder are in.
 *
 * Where the system frees the file of a killed holder, a free file ends an owner
 * whose pid a later process has. The same file says nothing about an owner that
 * did not state that rule, and a file that cannot be asked says nothing at
 * all.
 *
 * 1. Ask about a live process with a free, a missing and an unstated file.
 * 2. Ask about an owner of another process table that left only old traces, with
 *    its lock folder in place and gone.
 * 3. Hold a generation in a missing folder, which leaves nothing to end.
 *
 * @evidence contracts/testing.md#behavioral-verification The production decision reads real holder files, traces and folders.
 * @evidence contracts/testing.md#independent-expectations Each answer follows from the authored owner, file and age.
 * @evidence contracts/testing.md#distinguishing-cases Each row differs from its neighbor in one fact: the file, the stated rule or the folder.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process and no timer.
 */
export function test_a_free_holder_file_tells_that_its_owner_ended(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-holder-"));
  const own = ProcessIdentity.of();
  const folder = (name: string): string => {
    const directory = path.join(root, name);
    fs.mkdirSync(directory);
    return directory;
  };
  const ledger = new TestFailureLedger();
  const free = "is no longer running";
  for (const [name, stated, written, expected] of [
    ["free", { held: true }, true, free],
    ["missing", { held: true }, false, undefined],
    ["unstated", {}, true, undefined],
  ] as const)
    ledger.row(name, () => {
      const lockDir = folder(name);
      const file = path.join(lockDir, "holder-first");
      if (written) fs.writeFileSync(file, "signs\n");
      for (const generation of ["first", "second"])
        assert.equal(
          LockHolder.ended({
            generation,
            lockDir,
            owner: { ...own, ...stated },
            traces: [],
          }),
          generation === "first" ? expected : undefined,
          "a file speaks for its own generation only",
        );
    });

  const trace = path.join(root, "trace");
  fs.writeFileSync(trace, "");
  const old = new Date(Date.now() - 2 * LockHolder.UNSIGNED_AGE_MS);
  fs.utimesSync(trace, old, old);
  for (const [name, present] of [
    ["in place", true],
    ["gone", false],
  ] as const)
    ledger.row(`a remote owner whose lock is ${name}`, () => {
      const lockDir = present ? folder(name) : path.join(root, name);
      const look = (now: number) =>
        LockHolder.ended({
          generation: "remote",
          lockDir,
          now,
          owner: { ...own, scope: "elsewhere" },
          traces: [trace],
        });
      assert.equal(look(0), undefined, "one look shows no silence");
      assert.equal(
        look(1),
        present
          ? "belongs to another process table and left no trace for an hour"
          : undefined,
      );
      assert.equal(fs.existsSync(lockDir), present);
      if (present) assert.deepEqual(fs.readdirSync(lockDir), []);
    });

  ledger.row("a holder without a folder", () => {
    const lockDir = path.join(root, "never");
    LockHolder.hold(lockDir, "none");
    LockHolder.sustain(lockDir, "none", () =>
      assert.fail("nothing is held, so nothing is renewed"),
    );
    LockHolder.drop(lockDir, "none");
    assert.equal(fs.existsSync(lockDir), false);
  });
  ledger.throwIfFailed("an owner was believed ended or alive wrongly");
}
