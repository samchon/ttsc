import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { recordCacheFileUse } from "../../../../../packages/ttsc/src/plugin/internal/source/recordCacheFileUse";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a hit of a cache file moves its time to now, unless a use of the
 * last minutes stands for it.
 *
 * The collector takes that time for the last use. A hit that is not recorded
 * loses an entry in daily use, and one that always writes makes every load of a
 * watch write to the disk (samchon/ttsc#2787).
 *
 * 1. Record a use of a file last used a minute ago, half an hour ago, and at a
 *    time that a moved clock left ahead.
 * 2. Require the first time unchanged and the two others moved to now.
 *
 * @evidence contracts/testing.md#behavioral-verification recordCacheFileUse runs over real files, and their times are read before and after.
 * @evidence contracts/testing.md#independent-expectations The authored ages lie far on either side of the interval, and a recorded time has to lie within a minute of the clock.
 * @evidence contracts/testing.md#distinguishing-cases A recent use against an old one, and a time ahead of the clock, which is no recent use and would never age. That the collector keeps a recorded file belongs to the unit of its entries.
 * @evidence contracts/testing.md#execution-ownership A unit over one temporary directory whose times are set with utimes; no process starts.
 */
export function test_a_use_of_a_cache_file_is_recorded_unless_a_recent_one_stands(): void {
  const root = TestProject.tmpdir("ttsc-cache-use-");
  const minute = 60_000;
  const ledger = new TestFailureLedger();
  for (const [name, age, recorded] of [
    ["a use a minute ago", minute, false],
    ["a use half an hour ago", 30 * minute, true],
    ["a time ahead of the clock", -24 * 60 * minute, true],
  ] as const)
    ledger.row(name, () => {
      const file = path.join(root, `${name}.json`);
      fs.writeFileSync(file, "{}");
      const used = new Date(Date.now() - age);
      fs.utimesSync(file, used, used);
      const before = fs.statSync(file).mtimeMs;
      recordCacheFileUse(file);
      const after = fs.statSync(file).mtimeMs;
      assert.equal(after !== before, recorded);
      if (recorded) assert.ok(Math.abs(Date.now() - after) < minute);
    });
  ledger.throwIfFailed("a use of a cache file was recorded wrongly");
}
