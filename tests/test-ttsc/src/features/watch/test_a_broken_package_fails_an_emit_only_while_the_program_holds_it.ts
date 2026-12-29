import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorWorkspacePlans } from "../../internal/authorWorkspacePlans";

/**
 * Verifies a watched emit that a package or the watch refuses says so, and goes
 * on once nothing holds the package any more.
 *
 * The emit remembers which package owns each source. A broken package that
 * stayed remembered would refuse every later save, although no source of it is
 * left (samchon/ttsc#2510).
 *
 * 1. Refuse the config of a package: the emit fails with that error over a fresh
 *    listing. Let its source leave the Program: the emit lists once more and
 *    writes the entry alone.
 * 2. Let the watch refuse to register sources: the emit fails with that error and
 *    lists nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production planner runs over a real workspace, and the case supplies the refusals.
 * @evidence contracts/testing.md#independent-expectations Each error is the authored one, and the counts follow from what the Program holds.
 * @evidence contracts/testing.md#distinguishing-cases The same broken package in and out of the Program, and a refusal that is not the package's.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspaces; no compiler or host starts.
 */
export async function test_a_broken_package_fails_an_emit_only_while_the_program_holds_it(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("a broken package", async () => {
    const { at, entry, library, linked, named, open } = authorWorkspacePlans();
    const watch = open([linked]);
    await watch.save();
    fs.appendFileSync(at("packages", "engine", "tsconfig.json"), "\n");
    watch.state.unloadable = true;
    await assert.rejects(watch.save(), /config refused/);
    assert.equal(watch.calls.listings, 1);
    watch.state.program = [entry, library];
    assert.deepEqual(await watch.save(), {
      asks: 1,
      builds: 0,
      listings: 1,
      loads: 1,
    });
    assert.deepEqual(watch.written(), named([entry, "entry"]));
  });
  await ledger.rowAsync("a watch that refuses a registration", async () => {
    const { linked, open } = authorWorkspacePlans();
    const watch = open([linked]);
    await watch.save();
    watch.state.closed = true;
    await assert.rejects(watch.save(), /watch closed/);
    assert.equal(watch.calls.listings, 0);
  });
  ledger.throwIfFailed("a refused emit failed otherwise");
}
