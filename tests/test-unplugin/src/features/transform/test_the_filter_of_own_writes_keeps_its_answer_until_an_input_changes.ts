import assert from "node:assert/strict";
import path from "node:path";

import type { InputEntry } from "../../../../../packages/unplugin/src/core/observer/InputEntry";
import { createOwnWriteFilter } from "../../../../../packages/unplugin/src/core/observer/createOwnWriteFilter";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies ttsc's own writes are passed over only below a directory that holds
 * no input, and that a burst of them visits the inputs once.
 *
 * One plugin build writes thousands of files there, and each write once walked
 * every input of the project (samchon/ttsc#2339). An input can also lie there
 * under its physical spelling only, and its events must stay heard.
 *
 * 1. Register inputs beside, inside and linked into a written directory.
 * 2. Ask about 1,000 writes there, in a second written directory and outside.
 * 3. Require the answer of each place, and one walk for each directory.
 * 4. Take the input away, and require the first answer again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production filter answers every question, and its visits of the inputs are counted, also while there is none.
 * @evidence contracts/testing.md#independent-expectations Each answer follows from where the authored input lies. The visits and the entries they read are counted by the iterable that the unit supplies.
 * @evidence contracts/testing.md#distinguishing-cases Both spellings of an input are told apart, a sibling name from the directory itself, and the second input from the first. A directory with an input does not decide for the other.
 * @evidence contracts/testing.md#execution-ownership A source unit over authored names; no file, watcher or timer.
 */
export function test_the_filter_of_own_writes_keeps_its_answer_until_an_input_changes(): void {
  const root = path.resolve("/project");
  const cache = path.join(root, "cache");
  const records = path.join(root, "records");
  const outside = path.join(root, "input.json");
  const inside = path.join(cache, "input.json");
  let entries: readonly { file: string; physical?: string }[] = [];
  let visits = 0;
  let read = 0;
  const filter = createOwnWriteFilter(function* () {
    visits += 1;
    for (const entry of entries) {
      read += 1;
      yield entry as InputEntry;
    }
  });
  const ledger = new TestFailureLedger();
  for (const [name, inputs, passed, reads] of [
    ["no input", [], true, 0],
    ["an input outside", [{ file: outside }], true, 2],
    ["both outside", [{ file: outside, physical: outside }], true, 2],
    ["a sibling name", [{ file: `${cache}-other` }], true, 2],
    ["an input inside", [{ file: inside }], false, 2],
    ["a link from inside", [{ file: inside, physical: outside }], false, 2],
    ["a link into it", [{ file: outside, physical: inside }], false, 2],
    ["the second input", [{ file: outside }, { file: inside }], false, 4],
    ["the input left", [], true, 0],
  ] as const)
    ledger.row(name, () => {
      entries = inputs;
      filter.inputsChanged();
      visits = 0;
      read = 0;
      const directories = [records, cache];
      for (let event = 0; event < 1_000; ++event)
        for (const [file, answer] of [
          [path.join(cache, `object-${event}`), passed],
          [path.join(records, `record-${event}`), true],
          [outside, false],
          [`${cache}d.ts`, false],
        ] as const)
          assert.equal(filter.passesOver(directories, file), answer, file);
      assert.equal(visits, 2, "each directory visits the inputs once");
      assert.equal(read, reads, "a visit ends at the input it looks for");
    });
  ledger.throwIfFailed("the filter of own writes answers wrongly");
}
