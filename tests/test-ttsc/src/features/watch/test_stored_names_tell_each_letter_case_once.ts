import assert from "node:assert/strict";
import path from "node:path";

import { StoredNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/StoredNames";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the watch is told each stored name of a tracked entry once.
 *
 * An import can spell a source its own way for good, so a name that merely
 * differs from the tracked one must not start work at every save
 * (samchon/ttsc#3689).
 *
 * 1. Name entries as they are tracked, and with another case above them. Neither
 *    differs.
 * 2. Rename an entry and name it by either name. The stored name is told once.
 *    Rename it back and it is told again.
 * 3. Name an entry whose folder cannot be read, one that is gone and one of a
 *    folder that holds both names. The best name left is told once.
 * 4. Ask about two entries of one folder in one batch, and about one in the next.
 *    The folder is listed once for each batch.
 * 5. Forget the entry. The same name is told again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production class reads authored listings, and its answers and its reads are compared.
 * @evidence contracts/testing.md#independent-expectations Each listing is authored, so the stored name and the number of reads are known.
 * @evidence contracts/testing.md#distinguishing-cases An exact, a renamed, a restored, an unreadable, a missing and a doubled name, and one batch against two.
 * @evidence contracts/testing.md#execution-ownership The listings live in memory; nothing reads the disk.
 */
export function test_stored_names_tell_each_letter_case_once(): void {
  const ledger = new TestFailureLedger();
  const folder = path.resolve("src");
  const at = (name: string): string => path.join(folder, name);
  const open = (stored: string[] | Error) => {
    let reads = 0;
    const state = { stored };
    const names = new StoredNames((directory) => {
      assert.equal(directory, folder);
      ++reads;
      if (state.stored instanceof Error) throw state.stored;
      return state.stored;
    });
    const take = (
      named: string,
      batch = new Map<string, readonly string[]>(),
    ) => names.take(named.toLowerCase(), at(named), at("main.ts"), batch);
    return { names, reads: () => reads, state, take };
  };

  ledger.row("a tracked name asked for a listing", () => {
    const { names } = open(["main.ts"]);
    assert.equal(names.differs("k", at("main.ts"), at("main.ts")), false);
    assert.equal(
      names.differs("k", at("main.ts"), path.resolve("SRC", "main.ts")),
      false,
      "its folder tells its own name",
    );
    assert.equal(names.differs("k", at("Main.ts"), at("main.ts")), true);
  });

  ledger.row("a stored name was not told once", () => {
    const { names, state, take } = open(["other.ts", "Main.ts"]);
    assert.equal(take("Main.ts"), at("Main.ts"));
    assert.equal(take("Main.ts"), undefined);
    assert.equal(take("main.ts"), undefined, "the old name finds the same");
    assert.equal(names.differs("main.ts", at("Main.ts"), at("main.ts")), false);
    assert.equal(names.differs("main.ts", at("main.ts"), at("main.ts")), true);
    state.stored = ["main.ts"];
    assert.equal(take("main.ts"), at("main.ts"));
    assert.equal(take("main.ts"), undefined);
  });

  ledger.row("the old name of a renamed entry told nothing", () => {
    // The tracked name came from an import, and the disk now agrees with it.
    const { take } = open(["main.ts"]);
    assert.equal(take("MAIN.ts"), at("main.ts"));
    assert.equal(open(["main.ts"]).take("main.ts"), undefined);
  });

  ledger.row("an unknown stored name was dropped", () => {
    for (const stored of [new Error("EACCES"), ["other.ts"]]) {
      const { take } = open(stored);
      assert.equal(take("Main.ts"), at("Main.ts"));
      assert.equal(take("Main.ts"), undefined);
    }
    assert.equal(open(["MAIN.ts", "Main.ts"]).take("Main.ts"), at("Main.ts"));
    assert.equal(open(["Main.ts", "MAIN.ts"]).take("Main.ts"), at("Main.ts"));
  });

  ledger.row("a folder was not listed once for a batch", () => {
    const { reads, take } = open(["Main.ts", "Peer.ts"]);
    const batch = new Map<string, readonly string[]>();
    take("Main.ts", batch);
    take("Peer.ts", batch);
    assert.equal(reads(), 1);
    take("Main.ts");
    assert.equal(reads(), 2);
  });

  ledger.row("a forgotten entry kept its name", () => {
    const { names, take } = open(["Main.ts"]);
    take("Main.ts");
    names.retain(() => true);
    assert.equal(take("Main.ts"), undefined);
    names.retain((key) => key !== "main.ts");
    assert.equal(take("Main.ts"), at("Main.ts"));
  });
  ledger.throwIfFailed("the stored names of tracked entries");
}
