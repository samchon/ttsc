import assert from "node:assert/strict";
import fs from "node:fs";

import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { registerProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/registerProjectRecord";
import { createSignalProject } from "../../internal/createSignalProject";

/**
 * Verifies a module whose signal cannot be created depends on the project's
 * record instead, and that a place that is no signal is never written.
 *
 * The signal lies in a folder others can write to. Without a file to watch, the
 * module would keep its first result for the whole session.
 *
 * 1. Put a folder in the signal's place and register a module: assert that the
 *    host is handed the record.
 * 2. Move a signal that does not exist and the folder: assert that the first moves
 *    nothing and the second is refused. Ask which record each signal belongs
 *    to.
 *
 * @evidence contracts/testing.md#behavioral-verification The real registration and signal functions meet a folder where the signal belongs.
 * @evidence contracts/testing.md#independent-expectations The record is the file every module depended on before there were signals.
 * @evidence contracts/testing.md#distinguishing-cases An absent signal, a refused one and a module's own tell the three answers apart.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project; no process starts.
 */
export function test_module_depends_on_the_record_without_a_signal(): void {
  const project = createSignalProject();
  const signal = project.watched.get("project")!;
  assert.equal(projectSignals.move(signal), false, "nothing depends on it");

  // 1. The registration.
  fs.mkdirSync(signal);
  const handed: string[] = [];
  const refuse = () => assert.fail("no signal exists");
  assert.equal(
    registerProjectRecord({
      addWatchFile: (file) => void handed.push(file),
      module: {
        file: project.source("a.ts"),
        watchModule: refuse,
        watchProject: refuse,
      },
      registration: {
        failed: false,
        inputs: () => [],
        record: project.record,
      },
    }),
    undefined,
  );
  assert.deepEqual(handed, [project.record]);

  // 2. The place itself.
  assert.throws(() => projectSignals.move(signal), /unsafe project signal/);
  assert.equal(projectSignals.recordOf(signal), project.record);
  assert.equal(
    projectSignals.recordOf(project.watched.get("a.ts")!),
    undefined,
    "a module's signal names no record",
  );
}
