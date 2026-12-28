import assert from "node:assert/strict";

import { EvidenceBenchmarkProcessWatch } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkProcessWatch.mjs";
import { probeLocalProcess } from "../../../../../packages/ttsc/src/system/process/probeLocalProcess";

/**
 * Verifies the monitor removes the login of a runner that ended first (#3667),
 * also when the system refuses at first (#3904).
 *
 * 1. Watch a runner and its agent through each order of their ends.
 * 2. Let the runner release the copies itself, or end before it can.
 * 3. Give the id of the ended agent to another process, and the id of the runner.
 * 4. Refuse the end of the agent, or the removal of its login, for one look and
 *    for good.
 * 5. Probe an id that runs, one that is gone and one that refuses the signal.
 *
 * @evidence contracts/testing.md#behavioral-verification The monitor process calls this check every second and ends when it answers true.
 * @evidence contracts/testing.md#independent-expectations An interrupted runner releases nothing, so the monitor must stay until the agent ended and the copies are gone. An agent that still runs can write its login again.
 * @evidence contracts/testing.md#distinguishing-cases The agent can end before or after the runner. A reused id must not lead to the end of a foreign process, and one that a foreign user holds must not keep the monitor waiting. A login that stays must not keep the folder after it, and one that stays for good must not keep the monitor.
 * @evidence contracts/testing.md#execution-ownership The case answers for the processes and the files, and starts and ends none.
 */
export function test_benchmark_process_watch_removes_the_login(): void {
  const begin = () => {
    const state = {
      owner: true,
      target: true,
      /** Whether the agent survives its end. */
      refused: false,
      /** Files that cannot be removed. */
      open: new Set<string>(),
      files: new Set(["home/auth.json", "home"]),
      deeds: [] as string[],
    };
    const watch = new EvidenceBenchmarkProcessWatch(
      ["home/auth.json", "home"],
      {
        ownerRuns: () => state.owner,
        targetRuns: () => state.target,
        endTarget: () => {
          state.deeds.push("end");
          state.target = state.refused;
        },
        exists: (file) => state.files.has(file),
        remove: (file) => {
          if (state.open.has(file)) throw new Error("EBUSY");
          if (state.files.delete(file)) state.deeds.push(file);
        },
      },
    );
    return { state, watch };
  };

  const interrupted = begin();
  assert.equal(interrupted.watch.check(), false);
  interrupted.state.owner = false;
  assert.equal(interrupted.watch.check(), false, "nobody saw the agent end");
  assert.equal(interrupted.watch.check(), true);
  assert.deepEqual(interrupted.state.deeds, ["end", "home/auth.json", "home"]);

  const regular = begin();
  regular.state.target = false;
  assert.equal(regular.watch.check(), false);
  regular.state.files.clear();
  assert.equal(regular.watch.check(), true);
  assert.deepEqual(regular.state.deeds, []);

  const reused = begin();
  reused.state.target = false;
  assert.equal(reused.watch.check(), false);
  reused.state.target = true;
  reused.state.owner = false;
  assert.equal(reused.watch.check(), true);
  assert.deepEqual(reused.state.deeds, ["home/auth.json", "home"]);

  const surviving = begin();
  surviving.state.owner = false;
  surviving.state.refused = true;
  assert.equal(surviving.watch.check(), false);
  surviving.state.owner = true;
  surviving.state.refused = false;
  surviving.state.files.add("home/auth.json");
  assert.equal(surviving.watch.check(), false);
  assert.equal(surviving.watch.check(), true);
  assert.deepEqual(surviving.state.deeds, [
    "end",
    "home/auth.json",
    "home",
    "end",
    "home/auth.json",
  ]);

  const locked = begin();
  locked.state.target = false;
  locked.state.owner = false;
  locked.state.open.add("home/auth.json");
  assert.equal(locked.watch.check(), false, "a login stayed behind");
  assert.deepEqual(locked.state.deeds, ["home"]);
  locked.state.open.clear();
  assert.equal(locked.watch.check(), true);
  assert.deepEqual(locked.state.deeds, ["home", "home/auth.json"]);

  const lost = begin();
  lost.state.target = false;
  lost.state.owner = false;
  lost.state.open.add("home/auth.json");
  for (let look = 1; look < EvidenceBenchmarkProcessWatch.LOOKS; ++look)
    assert.equal(lost.watch.check(), false);
  assert.equal(lost.watch.check(), true, "the monitor never ends");

  for (const [refusal, runs] of [
    [undefined, true],
    ["ESRCH", false],
    ["EPERM", false],
  ] as const) {
    const probe = probeLocalProcess(7, {
      signal: () => {
        if (refusal !== undefined)
          throw Object.assign(new Error(refusal), { code: refusal });
      },
    });
    assert.equal(EvidenceBenchmarkProcessWatch.runs(probe), runs, refusal);
  }
}
