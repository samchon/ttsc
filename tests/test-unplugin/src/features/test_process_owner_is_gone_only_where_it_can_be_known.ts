import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ProcessIdentity } from "../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { ProcessOwner } from "../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the one rule that lets a lock, a partial write or a directory of
 * another process be reclaimed: its owner is gone only by a definite answer of
 * its own process table, or by a day of silence from another one.
 *
 * A wrong "gone" takes a live owner's storage. The records named their owner by
 * pid alone, so a live process of another container that shares the volume read
 * as absent, and a reused pid kept a dead owner's storage (samchon/ttsc#2521).
 *
 * 1. Judge owners of this table by each answer the system gives, and require the
 *    recorded pid, table and start to reach the system.
 * 2. Judge owners of another table by the age of what they left, without asking,
 *    and ask about one of the same host where neither side can name its table.
 * 3. Judge texts that are no owner names.
 * 4. Ask the running system about this process and an id above every limit.
 *
 * @evidence contracts/testing.md#behavioral-verification The production name and predicate run over supplied system answers and real files, then over the running system.
 * @evidence contracts/testing.md#independent-expectations Only an absent process of the same table is gone, and the ages lie on both sides of the documented day. The expected column is written by hand.
 * @evidence contracts/testing.md#distinguishing-cases Each answer of the system, an earlier version's pid, a fresh and an old record of another table, no record, a missing file, an identity without a table and malformed names. A foreign owner's row fails when it is asked about.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. No process runs.
 */
export function test_process_owner_is_gone_only_where_it_can_be_known(): void {
  const here = ProcessIdentity.of();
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

  // 1. This table.
  const named = ProcessOwner.format({ ...here, pid: 41, start: "8812" });
  for (const [owner, start] of [
    ["41", undefined],
    [named, "8812"],
  ] as const)
    for (const [result, gone] of [
      ["absent", true],
      ["present", false],
      ["unknown", false],
      ["remote", false],
    ] as const)
      for (const file of [undefined, old])
        assert.equal(
          ProcessOwner.gone(owner, file, (identity) => {
            assert.equal(identity.pid, 41);
            assert.equal(identity.start, start);
            assert.equal(
              identity.scope,
              start === undefined ? undefined : here.scope,
            );
            return { result };
          }),
          gone,
          `${owner}: ${result}, whatever the age`,
        );

  // 2. Another table. A host name stands in for a table without a name, so the
  // same host is asked about and another one is not.
  const unasked = () => assert.fail("a foreign owner is never asked about");
  const unnamed = { hostname: "box", pid: 41 };
  const tabled = { ...unnamed, scope: "linux/boot/pid:[1]/" };
  for (const [owner, asker] of [
    [{ ...tabled, scope: "linux/boot/pid:[2]/" }, tabled],
    [tabled, unnamed],
    [unnamed, tabled],
    [{ ...unnamed, hostname: "other" }, unnamed],
  ] as const)
    for (const [file, gone] of [
      [undefined, false],
      [fresh, false],
      [old, true],
      [path.join(directory, "missing"), false],
    ] as const)
      assert.equal(
        ProcessOwner.gone(ProcessOwner.format(owner), file, unasked, asker),
        gone,
        `${JSON.stringify(owner)} for ${JSON.stringify(asker)}: ${file}`,
      );
  for (const [result, gone] of [
    ["absent", true],
    ["present", false],
  ] as const)
    assert.equal(
      ProcessOwner.gone(
        ProcessOwner.format({ ...unnamed, hostname: "BOX" }),
        old,
        (identity) => {
          assert.deepEqual(identity, unnamed);
          return { result };
        },
        unnamed,
      ),
      gone,
      `a host without a named table: ${result}, whatever the age`,
    );

  // 3. No owner names.
  for (const text of ["", "0", "-1", "041", "1.5", "x41", "41-", "41-abc"])
    assert.equal(ProcessOwner.gone(text, old, unasked), false, text);

  // 4. The running system.
  assert.match(ProcessOwner.name(), /^\d+-[0-9a-f]{8}(?:-\d+)?$/);
  assert.equal(ProcessOwner.name(), ProcessOwner.format(here));
  for (const own of [ProcessOwner.name(), String(process.pid)])
    assert.equal(ProcessOwner.gone(own), false);
  // No system gives out an id this large.
  assert.equal(ProcessOwner.gone(String(0x7fffffff)), true);
}
