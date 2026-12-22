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
 * Verifies the bridge tells a host of every record move it makes, and of no
 * other, so a host whose watcher cannot observe the record still updates the
 * modules that depend on it (samchon/ttsc#1942).
 *
 * Farm keeps its records below `node_modules/.cache/ttsc/unplugin`, where its
 * watcher ignores every path, so the adapter asks Farm to update the record's
 * dependents for each move. A move it is not told of leaves a type-only edit
 * unbuilt; a move it is told of that never landed asks Farm to update from a
 * record that did not change.
 *
 * 1. Register a delivery that read a state the disk no longer holds, and assert
 *    the first move is announced at once with the absolute paths of the record
 *    and of the project's signal, and that the run is still owed.
 * 2. Assert each later move is announced as it lands, and that a registration of
 *    the current state ends both and takes back the runs announced before.
 * 3. Remove another record, register a stale delivery for it, and assert the move
 *    that cannot land is not announced.
 *
 * @evidence contracts/testing.md#behavioral-verification Opens the real bridge with quiet observation doubles, scripted retry timers and an announce collector over actual record files; asserts the announced paths against each record's signal as it moves.
 * @evidence contracts/testing.md#independent-expectations One announcement per landed move of each file, with the absolute spelling the record was registered under, follows from Farm needing one update request per change it cannot observe.
 * @evidence contracts/testing.md#distinguishing-cases The first move, later moves on the retry schedule, the end of moves after an answering registration, and a move of a missing record that lands nowhere.
 * @evidence contracts/testing.md#execution-ownership A source unit that owns its temporary records and closes the bridge in finally; no build host runs.
 */
export async function test_watch_bridge_announces_each_move_to_a_host_that_cannot_watch_the_record(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-watch-bridge-announce-"),
  );
  const tool = path.join(root, "node_modules", ".cache", "ttsc", "unplugin");
  const quiet = {
    poll: () => ({ close: () => undefined }),
    watch: () => ({ close: () => undefined }),
  };
  const declaration = path.join(root, "src", "types.d.ts");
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
  const write = (tsconfig: string) => {
    const record = projectRecordFile(tool, tsconfig);
    writeProjectRecordFile(record, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {},
      membership: null,
      root,
      signal: 0,
      tsconfig,
    });
    return record;
  };
  const record = write(path.join(root, "tsconfig.json"));
  const signal = () => readProjectRecordFile(record)?.signal;
  const timers = createScriptedTimers();
  const announced: string[] = [];
  const owing: (() => boolean)[] = [];
  const bridge = openHostWatchBridge(
    root,
    { ...quiet, later: timers.later },
    false,
    (moved, owed) => {
      announced.push(moved);
      owing.push(owed);
    },
  );
  try {
    // 1. The declaration does not exist, so a delivery that read it is stale.
    // A module of an older adapter depends on the record, others on the signal.
    bridge.register(record, recorded(true));
    assert.equal(signal(), 1, "the record moved at once");
    const files = [
      path.resolve(record),
      path.resolve(record).replace(/\.json$/, ".signal"),
    ];
    assert.deepEqual(announced, files, "and both files were announced");
    assert.ok(owing.every((owed) => owed()));

    // 2. Every later move is announced as it lands, and an answer ends both.
    timers.advance(50);
    assert.equal(signal(), 2, "the second move landed");
    assert.deepEqual(announced, [...files, ...files], "and was announced");
    bridge.register(record, recorded(false));
    assert.ok(!owing.some((owed) => owed()), "no request is needed any more");
    timers.advance(3_600_000);
    assert.equal(signal(), 2, "the answered record moves no more");
    assert.equal(announced.length, 4, "and nothing more is announced");

    // 3. A record that is gone cannot move, and nothing is announced for it.
    const gone = write(path.join(root, "tsconfig.gone.json"));
    fs.rmSync(gone);
    bridge.register(gone, recorded(true));
    timers.advance(3_600_000);
    assert.equal(fs.existsSync(gone), false, "the bridge brought nothing back");
    assert.equal(announced.length, 4, "and announced no move for it");
  } finally {
    await bridge.close();
  }
}
