import assert from "node:assert/strict";

import { EditedOutsideProgram } from "../../../../../packages/ttsc/src/launcher/internal/watch/EditedOutsideProgram";
import type { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a file that was edited while it was no member counts as edited after
 * the build read it, unless both looks at it prove the opposite
 * (samchon/ttsc#2850, samchon/ttsc#3045).
 *
 * A build that admits the file may have read it before the edit. An edit that
 * is ruled out wrongly leaves the program with the former text.
 *
 * 1. Edit a file before a build that then admits it, with the same file and
 *    content at both looks: the build read the edited text.
 * 2. Take one part of that proof away: the start of the build, a time before it,
 *    either look, a read of the text, the file or its content.
 * 3. Edit a file again: the last look decides, and the file is kept once.
 * 4. Edit more files than are kept by name: every file counts as edited.
 *
 * @evidence contracts/testing.md#behavioral-verification The production record takes each edit and answers for each member.
 * @evidence contracts/testing.md#independent-expectations The stamps and the start of the build are literal, and the largest whole number is later than every edit.
 * @evidence contracts/testing.md#distinguishing-cases Each row takes one part away from the one proof that rules an edit out. A file that nobody edited counts as edited only past the limit.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored values; it reads no file and starts nothing.
 */
export function test_an_edit_outside_the_program_is_ruled_out_only_by_proof(): void {
  const ledger = new TestFailureLedger();
  const observed = { owner: "1:2", content: "3:4:5", fingerprint: "" };
  const member = { ...observed, fingerprint: "read" };
  const later = Number.MAX_SAFE_INTEGER;
  /** A record of two names at most, in which `a` was edited. */
  const record = (stamp?: WatchFileSnapshot.Stamp): EditedOutsideProgram => {
    const edited = new EditedOutsideProgram(2);
    edited.add("a", stamp);
    return edited;
  };

  for (const [name, stamp, startedAt, current, expected] of [
    ["a proof", observed, later, member, false],
    ["a build that began before", observed, 0, member, true],
    ["an unknown start", observed, undefined, member, true],
    ["no look by the build", observed, later, undefined, true],
    ["a look that read no text", observed, later, observed, true],
    ["no look at the edit", undefined, later, member, true],
    ["another file", observed, later, { ...member, owner: "1:7" }, true],
    ["another content", observed, later, { ...member, content: "3:6:5" }, true],
  ] as const)
    ledger.row(name, () =>
      assert.equal(record(stamp).has("a", startedAt, current), expected),
    );
  ledger.row("the last look decides", () => {
    const edited = record(observed);
    edited.add("a");
    assert.equal(edited.has("a", later, member), true);
    edited.add("a", observed);
    assert.equal(edited.has("a", later, member), false);
    assert.equal(edited.size, 1);
  });
  ledger.row("up to the limit", () => {
    const edited = record(observed);
    edited.add("b");
    assert.equal(edited.size, 2);
    assert.deepEqual(
      ["a", "b", "c"].map((key) => edited.has(key)),
      [true, true, false],
    );
  });
  ledger.row("past the limit", () => {
    const edited = record(observed);
    edited.add("b");
    for (const key of ["c", "d"]) {
      edited.add(key);
      assert.equal(edited.size, 0, `${key} is past the limit`);
      assert.equal(edited.has("a", later, member), true, "the proof is lost");
      assert.equal(edited.has("e"), true, "no other edit is ruled out");
    }
  });
  ledger.throwIfFailed("an edit was ruled out wrongly");
}
