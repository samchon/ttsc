import assert from "node:assert/strict";
import crypto from "node:crypto";

import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a process recorded by name counts as gone only by a definite answer
 * of its own process table.
 *
 * The temporary folders of ttsc and the records of its adapters each wrote and
 * judged this name by code of their own (samchon/ttsc#3932). A wrong "gone"
 * takes the storage of a live process, and a pid alone says nothing about a
 * process of another container (samchon/ttsc#2521).
 *
 * 1. Name processes with and without a start and a table, and this one.
 * 2. Judge names of this table by each answer the system gives. Only an absent
 *    process is gone, and the caller is not asked.
 * 3. Judge names of another table. The caller alone decides, and without its
 *    answer the owner stays. Where no table has a name, the host stands for
 *    it.
 * 4. Judge texts that are no names, and ask the running system.
 *
 * @evidence contracts/testing.md#behavioral-verification The production name and predicate run over supplied answers, then over the running system.
 * @evidence contracts/testing.md#independent-expectations The case hashes the table itself and writes each expected answer by hand.
 * @evidence contracts/testing.md#distinguishing-cases Every answer of the system, an earlier version's pid, both answers of a caller, equal and different hosts without a table, and malformed names differ in one fact each. An owner that is asked in the wrong place fails its row.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files. No process starts.
 */
export function test_a_process_name_is_gone_only_where_it_can_be_known(): void {
  const ledger = new TestFailureLedger();
  const table = "linux/boot/pid:[1]/";
  const here = { hostname: "box", pid: 7, scope: table };
  const unnamed = { hostname: "box", pid: 7 };
  const hash = (text: string): string =>
    crypto.createHash("sha256").update(text).digest("hex").slice(0, 8);
  const own = `41-${hash(table)}-8812`;
  const unasked = () => assert.fail("the system was asked");
  const undecided = () => assert.fail("the caller was asked");

  // 1.
  for (const [owner, name] of [
    [{ ...here, pid: 41, start: "8812" }, own],
    [{ ...here, pid: 41 }, `41-${hash(table)}`],
    [{ hostname: "BOX", pid: 41 }, `41-${hash("host/box")}`],
  ] as const)
    ledger.row(`the name ${name}`, () =>
      assert.equal(ProcessIdentity.name(owner), name),
    );
  ledger.row("this process", () =>
    assert.equal(
      ProcessIdentity.name(),
      ProcessIdentity.name(ProcessIdentity.of()),
    ),
  );

  // 2.
  for (const [name, asked] of [
    [own, { hostname: "box", pid: 41, scope: table, start: "8812" }],
    ["41", { hostname: "box", pid: 41 }],
  ] as const)
    for (const [result, gone] of [
      ["absent", true],
      ["present", false],
      ["unknown", false],
    ] as const)
      ledger.row(`${name} is ${result}`, () =>
        assert.equal(
          ProcessIdentity.gone(
            name,
            undecided,
            (owner) => {
              assert.deepEqual(owner, asked);
              return { result };
            },
            here,
          ),
          gone,
        ),
      );

  // 3.
  for (const [asker, name] of [
    [here, `41-${hash("linux/boot/pid:[2]/")}-8812`],
    [here, `41-${hash("host/box")}`],
    [unnamed, own],
    [unnamed, `41-${hash("host/other")}`],
  ] as const)
    for (const [answer, gone] of [
      [undefined, false],
      [() => false, false],
      [() => true, true],
    ] as const)
      ledger.row(`${name} for ${asker.hostname}: ${gone}`, () =>
        assert.equal(ProcessIdentity.gone(name, answer, unasked, asker), gone),
      );
  ledger.row("a host whose table has no name", () =>
    assert.equal(
      ProcessIdentity.gone(
        `41-${hash("host/box")}`,
        undecided,
        (owner) => {
          assert.deepEqual(owner, { hostname: "box", pid: 41 });
          return { result: "absent" };
        },
        unnamed,
      ),
      true,
    ),
  );

  // 4.
  for (const text of ["", "0", "-1", "041", "1.5", "x41", "41-", "41-abc"])
    ledger.row(`no name: ${text}`, () =>
      assert.equal(ProcessIdentity.gone(text, undecided, unasked), false),
    );
  for (const [name, gone] of [
    [ProcessIdentity.name(), false],
    [String(process.pid), false],
    // No system gives out an id this large.
    [String(0x7fffffff), true],
  ] as const)
    ledger.row(`the running system about ${name}`, () =>
      assert.equal(ProcessIdentity.gone(name, undecided), gone),
    );
  ledger.throwIfFailed("a recorded process was misjudged");
}
