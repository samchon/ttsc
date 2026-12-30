import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredRuntimeStore } from "../../internal/AuthoredRuntimeStore";

/**
 * Verifies a marker or a request that cannot be written changes nothing that a
 * run is served.
 *
 * Both only help the next run. A build that failed on them would stop a program
 * whose outputs are already there.
 *
 * 1. Block the completion marker of a parked build, and publish that build.
 * 2. Block the folder in which a run saves its request, so it can adopt nothing,
 *    and require a build of its own.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache publishes and adopts real folders around an occupied name, and each request reads its script.
 * @evidence contracts/testing.md#independent-expectations Each script holds the number of its build, so the text tells which one was served.
 * @evidence contracts/testing.md#distinguishing-cases The marker belongs to a system store, and the request to a run with a project's own store.
 * @evidence contracts/testing.md#execution-ownership A unit over two private stores. No process starts.
 */
export function test_a_store_that_cannot_be_written_changes_no_answer(): void {
  const ledger = new TestFailureLedger();
  ledger.row("a folder in place of the completion marker", () => {
    const store = new AuthoredRuntimeStore();
    const { parked } = store.saved(store.request().emitDir).plan;
    store.park();
    fs.mkdirSync(path.join(parked, "publication-completed"));
    const before = fs.readdirSync(parked).sort();
    assert.equal(store.request({ delivery: "publish" }).text, "build 1");
    assert.ok(
      fs.readdirSync(store.directory).some((name) => name.endsWith(".bundle")),
    );
    assert.deepEqual(fs.readdirSync(parked).sort(), before);
  });
  ledger.row("a run that cannot save its request", () => {
    const store = new AuthoredRuntimeStore(false);
    const { parked } = store.saved(store.request().emitDir).plan;
    store.park();
    store.run = path.join(store.system, "project", "next-run");
    fs.mkdirSync(store.run);
    fs.writeFileSync(store.parks, "occupied");
    const second = store.request();
    assert.equal(second.text, "build 2");
    assert.equal(
      second.decisions.at(-1),
      "not-recorded cache-publication-io-or-output-failure",
    );
    assert.equal(fs.existsSync(parked), false, "the new build replaces it");
  });
  ledger.throwIfFailed("a store that cannot be written");
}
