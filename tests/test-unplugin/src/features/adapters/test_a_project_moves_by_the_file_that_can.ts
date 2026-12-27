import assert from "node:assert/strict";
import fs from "node:fs";

import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { signalProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/signalProjectRecordFile";
import { createSignalProject } from "../../internal/createSignalProject";
import { refusesWrites } from "../../internal/refusesWrites";

/**
 * Verifies a project's record and its signal move independently, and that a
 * start which requires the move learns of the file that did not.
 *
 * Where something else holds the signal's place, every host depends on the
 * record. Stopping at the signal left those hosts with a stale module after
 * each change.
 *
 * 1. Put a folder in the signal's place, move the project and assert that the
 *    record moved, for a start that requires it too.
 * 2. Make the signal and then the record refuse a write, and assert that the other
 *    one moves and that a start which requires the move is stopped.
 *
 * @evidence contracts/testing.md#behavioral-verification The real move runs over real files, whose bytes are compared.
 * @evidence contracts/testing.md#independent-expectations A host is handed the record exactly where no signal file exists, as `registerProjectRecord` states, so a refused signal file stops a required move and a folder does not.
 * @evidence contracts/testing.md#distinguishing-cases A folder, a signal that refuses and a record that refuses each leave another file able to move.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project; no process starts.
 */
export function test_a_project_moves_by_the_file_that_can(): void {
  const { record } = createSignalProject();
  const signal = projectSignals.ofProject(record);
  const number = () => readProjectRecordFile(record)?.signal;

  // 1. A folder holds the signal's place.
  fs.mkdirSync(signal);
  assert.equal(
    signalProjectRecordFile(record),
    true,
    "the record moves although a folder holds the signal's place",
  );
  assert.equal(number(), 1);
  assert.equal(signalProjectRecordFile(record, false, true), true);
  assert.equal(number(), 2);
  assert.equal(
    readProjectRecordFile(record)?.told,
    undefined,
    "no module was told by a signal",
  );
  fs.rmdirSync(signal);

  // 2. One of two files refuses.
  projectSignals.ensure(signal, "");
  const required = () => signalProjectRecordFile(record, false, true);
  refusesWrites([signal], () => {
    const text = fs.readFileSync(signal, "utf8");
    assert.equal(signalProjectRecordFile(record), true);
    assert.equal(number(), 3, "the record moves beside a refused signal");
    assert.equal(fs.readFileSync(signal, "utf8"), text);
    assert.throws(required, /cannot invalidate project record/);
  });
  refusesWrites([record], () => {
    const text = fs.readFileSync(signal, "utf8");
    const before = number();
    assert.equal(signalProjectRecordFile(record), true);
    assert.notEqual(fs.readFileSync(signal, "utf8"), text);
    assert.throws(required, /cannot invalidate project record/);
    assert.equal(number(), before);
  });
}
