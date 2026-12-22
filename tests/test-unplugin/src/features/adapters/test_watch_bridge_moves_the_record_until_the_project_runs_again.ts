import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { TestProject } from "../../../../utils/src/TestProject";
import { createScriptedTimers } from "../../internal/createScriptedTimers";

/**
 * Verifies the bridge moves a project's record at once when a registered
 * delivery read a state that no longer holds, keeps moving it until a
 * registration proves a delivery read the current state, and stops then
 * (samchon/ttsc#1423).
 *
 * A host takes a file's state as its baseline at a moment of its own: Turbopack
 * when the loader returns, Rspack when its watcher records the time after a
 * build, Rolldown after the build a change landed in. A record moved before
 * that moment is part of the baseline, so the move is repeated with a growing
 * delay until a registration answers it. A run that merely started proves
 * nothing: measured on `next dev`, a run that began before the change read the
 * old state, and stopping the moves for it left one module of four on the old
 * value.
 *
 * 1. Write a record, register it with a delivery that read a declaration the disk
 *    no longer holds, and assert the record's signal moved at once, again after
 *    a delay, and again later.
 * 2. Register the same generation again, as every module of it does, and assert
 *    nothing changes; register a new generation that read the old state, and
 *    assert it is signalled at once; then register the current state and assert
 *    the moves stop.
 * 3. Close the bridge with moves still owed to another record, and assert it writes
 *    nothing more.
 *
 * What each module of a host owes across its builds is asserted by
 * `test_watch_bridge_runs_only_the_modules_a_change_reaches`.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   The real bridge registers stale and current predicate evidence; literal signal counts and owed-state assertions verify immediate and repeated moves and their end.
 * @evidence contracts/testing.md#independent-expectations
 *   A stale delivery must signal until a current-state registration answers it, and a closed bridge must write nothing.
 * @evidence contracts/testing.md#distinguishing-cases
 *   Covers stale initial evidence, identical generation registration, a new stale generation, a current answer and a closed bridge with another outstanding record.
 * @evidence contracts/testing.md#execution-ownership
 *   One in-process unit with quiet observation doubles, scripted retry timers and actual temporary records; it closes the bridge in finally and runs no build host.
 */
export async function test_watch_bridge_moves_the_record_until_the_project_runs_again(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-watch-bridge-confirm-"),
  );
  const tool = path.join(root, ".ttsc");
  const quiet = {
    poll: () => ({ close: () => undefined }),
    watch: () => ({ close: () => undefined }),
  };
  const tsconfig = path.join(root, "tsconfig.json");
  const record = projectRecordFile(tool, tsconfig);
  const declaration = path.join(root, "src", "types.d.ts");
  // What a delivery recorded of the declaration: read, or found missing.
  const recorded = (exists: boolean) => [
    {
      evidence: {
        identity: declaration,
        missing: !exists,
        state: {
          codec: "predicates" as const,
          observation: { fileExists: exists },
        },
      },
      file: declaration,
    },
  ];
  // The declaration does not exist, so a delivery that read it is stale.
  const stale = recorded(true);
  const current = recorded(false);
  const timers = createScriptedTimers();
  writeProjectRecordFile(record, {
    compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
    inputs: {},
    membership: null,
    root,
    signal: 0,
    tsconfig,
  });
  const signal = () => readProjectRecordFile(record)?.signal;

  const bridge = openHostWatchBridge(root, { ...quiet, later: timers.later });
  try {
    bridge.register(record, stale);
    assert.equal(signal(), 1, "a stale registration moves the record at once");
    assert.ok(bridge.owes(record));
    assert.ok(bridge.owes(), "and the bridge owes a signal");
    timers.advance(49);
    assert.equal(signal(), 1, "the second move waits");
    timers.advance(1);
    assert.equal(signal(), 2, "the second move lands after 50 ms");
    timers.advance(199);
    assert.equal(signal(), 2, "the delay grew");
    timers.advance(1);
    assert.equal(signal(), 3, "the signal repeats after four times the delay");

    bridge.register(record, stale);
    assert.equal(
      signal(),
      3,
      "a delivery of the same generation registers nothing again",
    );
    assert.ok(bridge.owes(), "and answers nothing");
    bridge.register(record, recorded(true));
    assert.equal(
      signal(),
      4,
      "a new generation that read the old state is signalled again at once",
    );
    bridge.register(record, current);
    assert.equal(bridge.owes(), false, "the current state answers the signal");
    timers.advance(3_600_000);
    assert.equal(
      signal(),
      4,
      "a registration that read the current state stops the moves",
    );

    const other = projectRecordFile(
      tool,
      path.join(root, "tsconfig.other.json"),
    );
    writeProjectRecordFile(other, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {},
      membership: null,
      root,
      signal: 0,
      tsconfig: path.join(root, "tsconfig.other.json"),
    });
    bridge.register(other, stale);
    const owed = fs.readFileSync(other, "utf8");
    await bridge.close();
    timers.advance(3_600_000);
    assert.equal(
      fs.readFileSync(other, "utf8"),
      owed,
      "a closed bridge writes no owed move",
    );
  } finally {
    await bridge.close();
  }
}
