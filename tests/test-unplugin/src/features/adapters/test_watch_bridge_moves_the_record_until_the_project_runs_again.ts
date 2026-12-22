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
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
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
 * 3. Register a stale delivery, then the current state in a new pass: assert the
 *    bridge owes the signal for the rest of that pass only, since every module
 *    of a pass that began owing it ran. Begin a pass, register a stale delivery
 *    in it, then the current state: assert it owes that pass and the next, not
 *    the one after. Close the bridge with moves still owed to another record,
 *    and assert it writes nothing more.
 * 4. On a bridge whose observer hears an emitted change, change an input in a pass
 *    that settled no module yet, answer it, and assert the next pass owes
 *    nothing; then change it after the bridge told the host it may serve a
 *    cached module, answer it, and assert the next pass owes the signal and the
 *    one after does not.
 *
 * @evidence contracts/testing.md#behavioral-verification
 *   Authored bridges register stale and current predicate evidence and hear emitted changes to an actual file; literal signal counts and owed-state assertions verify immediate and repeated moves, pass debt and cessation after close.
 * @evidence contracts/testing.md#independent-expectations
 *   A stale delivery must signal until a current-state registration answers it. The answer owes the rest of its pass; a signal raised after a module of that pass was delivered or served from the cache also owes the next pass so that module cannot remain stale, while one owed at the pass's start or heard before the pass settled any module does not; a closed bridge must write nothing.
 * @evidence contracts/testing.md#distinguishing-cases
 *   Covers stale initial evidence, identical generation registration, a new stale generation, a current answer, pass debt for a signal owed at the pass's start, one heard before any settlement, one raised after a delivery and one raised after a cache answer, and a closed bridge with another outstanding record.
 * @evidence contracts/testing.md#execution-ownership
 *   test_watch_bridge_moves_the_record_until_the_project_runs_again calls openHostWatchBridge.register/begin/owes/close with quiet and emitting observation doubles, scripted retry timers and actual temporary records; this entry owns scheduled signal assertions and final closure of both bridges without a build host.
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

    // A host that asks per module whether its cache may serve it is answered
    // for the rest of the pass the signal was answered in: the delivery that
    // answered vouches for the state, not for the modules its pass served from
    // the cache before it. A signal owed when that pass began served it none,
    // so the debt ends with the pass.
    bridge.register(record, recorded(true));
    assert.ok(bridge.owes(), "a stale delivery owes the signal");
    const owedAtStart = bridge.begin();
    bridge.register(record, recorded(false), false, owedAtStart);
    assert.ok(
      bridge.owes(),
      "the delivery that answered it still owes the rest of its pass",
    );
    bridge.begin();
    assert.equal(
      bridge.owes(),
      false,
      "a pass that began owing the signal ran every module, so the next owes nothing",
    );

    // A signal raised after a module of the pass was delivered found that
    // module on the old state, and the next pass runs them all.
    const deliveredFirst = bridge.begin();
    bridge.register(record, recorded(true));
    assert.ok(bridge.owes(), "a stale delivery in the pass owes the signal");
    bridge.register(record, recorded(false), false, deliveredFirst);
    assert.ok(
      bridge.owes(),
      "the delivery that answered it still owes the rest of its pass",
    );
    bridge.begin();
    assert.ok(
      bridge.owes(),
      "and the next pass, which runs the module delivered before the change",
    );
    bridge.begin();
    assert.equal(bridge.owes(), false, "the pass after that owes nothing");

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

  // Signals the observer raises from a change it hears while a pass runs.
  let emit!: (event: string, file: string | null) => void;
  const heard = openHostWatchBridge(root, {
    caseSensitive: () => true,
    poll: () => ({ close: () => undefined }),
    watch: (_root, listener) => {
      emit = listener;
      return { close: () => undefined };
    },
  });
  const flag = path.join(root, "src", "flag.d.ts");
  const read = (exists: boolean) => [
    {
      evidence: {
        identity: flag,
        missing: !exists,
        state: {
          codec: "predicates" as const,
          observation: { fileExists: exists },
        },
      },
      file: flag,
    },
  ];
  const change = async (edit: () => void): Promise<void> => {
    const before = signal();
    edit();
    emit("change", flag);
    await waitFor(() => signal() !== before, "the observer to hear the change");
  };
  try {
    fs.mkdirSync(path.dirname(flag), { recursive: true });
    fs.writeFileSync(flag, "declare const flag: 1;\n");
    heard.register(record, read(true), false, heard.begin());

    // A change heard before the pass settled any module, served or
    // delivered, left none of them on the old state.
    const unsettled = heard.begin();
    await change(() => fs.unlinkSync(flag));
    heard.register(record, read(false), false, unsettled);
    assert.ok(
      heard.owes(),
      "the delivery that answered it still owes the rest of its pass",
    );
    heard.begin();
    assert.equal(
      heard.owes(),
      false,
      "a change heard before the pass settled a module owes the next pass nothing",
    );

    // A change heard after the host was told it may serve a module from its
    // cache found that module on the old state.
    const served = heard.begin();
    assert.equal(heard.owes(), false, "the host may serve a cached module");
    await change(() => fs.writeFileSync(flag, "declare const flag: 2;\n"));
    heard.register(record, read(true), false, served);
    assert.ok(
      heard.owes(),
      "the delivery that answered it still owes the rest of its pass",
    );
    heard.begin();
    assert.ok(
      heard.owes(),
      "and the next pass, which runs the module served before the change",
    );
    heard.begin();
    assert.equal(heard.owes(), false, "the pass after that owes nothing");
  } finally {
    await heard.close();
  }
}
