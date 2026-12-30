import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { AuthoredRuntimeStore } from "../../internal/AuthoredRuntimeStore";

/**
 * Verifies a run's owner does each saved park request, although the first entry
 * of their folder cannot be read.
 *
 * Reading a folder as a file throws. An owner that stopped there would lose
 * every build behind it, and the next run would compile them again.
 *
 * 1. Save the request of one build.
 * 2. Put a folder before it in the listing, and let the owner do the requests.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache saves the request, and the production owner reads the folder and moves the outputs.
 * @evidence contracts/testing.md#independent-expectations The name of the folder starts with a zero, and a request's name with the id of a process.
 * @evidence contracts/testing.md#distinguishing-cases A system store and a project's own one check an entry differently before they read it.
 * @evidence contracts/testing.md#execution-ownership A unit over two private stores. No process starts.
 */
export function test_a_folder_among_the_park_requests_hides_none(): void {
  for (const managed of [true, false]) {
    const store = new AuthoredRuntimeStore(managed);
    const { emitDir } = store.request();
    const { parked } = store.saved(emitDir).plan;
    fs.mkdirSync(path.join(store.parks, "0.json"));
    store.park();
    assert.equal(fs.existsSync(emitDir), false, `managed: ${managed}`);
    assert.equal(store.parkedText(parked), "build 1");
  }
}
