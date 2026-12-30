import assert from "node:assert/strict";
import fs from "node:fs";

import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createScriptedTimers } from "../../internal/createScriptedTimers";
import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies an error in a retry of the bridge ends neither the host nor the
 * retries (samchon/ttsc#3879).
 *
 * A retry runs in a timer, which has no caller. Node ended the host for an
 * error there, and nothing asked for the owed modules again.
 *
 * 1. Let the host refuse the announcement of a retry. Assert that the next retry
 *    comes after four times the delay, and that a registration of the same
 *    generation ends the retries once its state holds again.
 * 2. Close the bridge inside such an announcement, and assert that nothing moves
 *    afterwards.
 * 3. Let another compiler record a change that reaches no module. Fail the
 *    observation of its inputs, and assert that every module owes a run. Assert
 *    that none does if the observation succeeds.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge and observer run over the record, signal and source files of a temporary project. The assertions read these files and the answers of the bridge.
 * @evidence contracts/testing.md#independent-expectations A module that nobody observes may be stale, so it has to run. The delays are 50 ms and a second, times four, and each expected move is counted by hand.
 * @evidence contracts/testing.md#distinguishing-cases A refused and an accepted announcement, an open and a closed bridge, and an observation that fails beside one that succeeds after the same change.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers. No process, bundler or native watch opens.
 */
export async function test_an_error_in_a_retry_leaves_the_bridge_asking(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("the host refuses an announcement", async () => {
    const host = openRecordHost();
    try {
      host.faults.refuses = true;
      assert.deepEqual(host.advance(50), { announced: 0, signal: 2 });
      host.faults.refuses = false;
      assert.deepEqual(host.advance(199), { announced: 0, signal: 2 });
      assert.deepEqual(host.advance(1), { announced: 2, signal: 3 });
      assert.ok(host.owes());

      host.restore();
      assert.equal(host.owes(), false, "the state of the generation holds");
      assert.deepEqual(host.advance(3_600_000), { announced: 0, signal: 3 });
    } finally {
      await host.bridge.close();
    }
  });
  await ledger.rowAsync("the host closes the bridge and refuses", async () => {
    const host = openRecordHost();
    host.faults.before = () => void host.bridge.close();
    host.faults.refuses = true;
    assert.deepEqual(host.advance(50), { announced: 0, signal: 2 });
    host.faults.refuses = false;
    assert.deepEqual(host.advance(3_600_000), { announced: 0, signal: 2 });
    await host.bridge.close();
  });
  for (const fails of [true, false])
    await ledger.rowAsync(
      `the observation of a recorded state ${fails ? "fails" : "succeeds"}`,
      async () => {
        const project = createSignalProject();
        let failures = 0;
        const host = openSignalHost(
          project,
          { modules: true, passes: true },
          {
            clockMoved: () => {
              if (failures === 0) return false;
              failures -= 1;
              throw new Error("the clock did not answer");
            },
          },
        );
        try {
          const states = host.build(...project.modules);
          project.moved();
          assert.deepEqual(host.hear("loose.d.ts"), []);
          project.state(project.compile().inputs);
          failures = fails ? 1 : 0;
          assert.deepEqual(
            withoutError(() => host.advance(1_000)),
            [],
          );
          assert.equal(failures, 0, "the bridge observes the recorded state");
          assert.deepEqual(
            project.modules.map((name) => host.owes(name, states.get(name))),
            project.modules.map(() => fails),
            "every module owes a run if nothing observes the project",
          );
          assert.deepEqual(host.advance(3_999), []);
          assert.deepEqual(host.advance(1), fails ? ["project"] : []);
          host.build(...project.modules);
          project.moved();
          assert.deepEqual(host.overdue(), [], "one build answers all");
        } finally {
          await host.bridge.close();
        }
      },
    );
  ledger.throwIfFailed("an error in a retry of the bridge");
}

/**
 * A host that depends on the record of a project alone. Its last delivery read
 * a declaration that was edited since, so the record has moved once.
 */
function openRecordHost() {
  const project = createSignalProject();
  const declaration = project.source("types.d.ts");
  const text = fs.readFileSync(declaration, "utf8");
  const { inputs } = project.compile();
  const timers = createScriptedTimers();
  let announced = 0;
  const faults: { before?: () => void; refuses: boolean } = { refuses: false };
  const bridge = openHostWatchBridge(
    project.root,
    {
      caseSensitive: () => true,
      later: timers.later,
      poll: () => ({ close: () => undefined }),
      watch: () => ({ close: () => undefined }),
    },
    false,
    () => {
      if (faults.refuses) {
        faults.before?.();
        throw new Error("the host refused");
      }
      announced += 1;
    },
  );
  /** What the timers of this span did. */
  const advance = (milliseconds: number) => {
    announced = 0;
    withoutError(() => timers.advance(milliseconds));
    return {
      announced,
      signal: readProjectRecordFile(project.record)?.signal,
    };
  };
  project.edit("types.d.ts");
  bridge.register(project.record, inputs);
  assert.deepEqual(advance(0), { announced: 0, signal: 1 });
  return {
    advance,
    bridge,
    /** Whether the host refuses announcements, and what it does before. */
    faults,
    owes: () => bridge.owes(project.record),
    /** Undo the edit, and deliver the same generation again. */
    restore: () => {
      fs.writeFileSync(declaration, text);
      bridge.register(project.record, inputs);
    },
  };
}

/** Run what a timer runs, which has no caller to take an error. */
function withoutError<T>(run: () => T): T {
  let result!: T;
  assert.doesNotThrow(() => {
    result = run();
  }, "no error leaves a retry");
  return result;
}
