import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a check neither reads nor writes the state of a store that may not
 * change.
 *
 * Another user may own that store. Its state could hide errors of this project,
 * and state written there would lie in a place that ttsc does not own.
 *
 * 1. Persist the state of a check in a store that may change.
 * 2. Ask for the same state while the store may not change, and require none.
 * 3. Persist there, and require the store as it was.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store reads and writes real files, and the case supplies the answer whether a place may change.
 * @evidence contracts/testing.md#independent-expectations The state is authored text, and the names in the store are read before and after.
 * @evidence contracts/testing.md#distinguishing-cases The two readers and the two writers differ in that answer alone.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one temporary tree; no process starts.
 */
export function test_a_check_leaves_a_store_that_may_not_change(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-refused-check-state-"),
  );
  const directory = path.join(root, "store");
  /** The state a session starts with; `text` is what it persists. */
  const check = (
    key: string,
    allowed: boolean,
    text?: string,
  ): string | undefined => {
    const session = RuntimeIncrementalState.prepareCheckSession({
      key,
      directory,
      identity: "same",
      projectRoot: root,
      runDir: root,
      canChange: (location) => allowed || location !== directory,
    })!;
    const file = path.join(session.dir, "lint-state.json");
    const state = fs.existsSync(file)
      ? fs.readFileSync(file, "utf8")
      : undefined;
    if (text !== undefined) {
      fs.writeFileSync(file, text);
      session.persist();
    }
    session.cleanup();
    return state;
  };
  assert.equal(check("a", true, "linted"), undefined);
  assert.equal(check("a", true), "linted");
  assert.equal(check("a", false), undefined);
  const names = fs.readdirSync(directory).sort();
  assert.notEqual(names.length, 0);
  check("b", false, "lost");
  assert.deepEqual(fs.readdirSync(directory).sort(), names);
}
