import assert from "node:assert/strict";

import { EvidenceBenchmarkProcessWatch } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkProcessWatch.mjs";

/**
 * Verifies the monitor removes the login of a runner that ended first (#3667).
 *
 * 1. Watch a runner and its agent through each order of their ends.
 * 2. Let the runner release the copies itself, or end before it can.
 * 3. Give the id of the ended agent to another process.
 *
 * @evidence contracts/testing.md#behavioral-verification The monitor process calls this check every second and ends when it answers true.
 * @evidence contracts/testing.md#independent-expectations An interrupted runner releases nothing, so the monitor must stay until the copies are gone.
 * @evidence contracts/testing.md#distinguishing-cases The agent can end before or after the runner. A reused id must not lead to the end of a foreign process.
 * @evidence contracts/testing.md#execution-ownership The case answers for the processes and the files, and starts and ends none.
 */
export function test_benchmark_process_watch_removes_the_login(): void {
  const begin = () => {
    const state = {
      owner: true,
      target: true,
      files: new Set(["home/auth.json", "home"]),
      deeds: [] as string[],
    };
    const watch = new EvidenceBenchmarkProcessWatch(
      ["home/auth.json", "home"],
      {
        ownerRuns: () => state.owner,
        targetRuns: () => state.target,
        endTarget: () => void state.deeds.push("end"),
        exists: (file) => state.files.has(file),
        remove: (file) => {
          state.files.delete(file);
          state.deeds.push(file);
        },
      },
    );
    return { state, watch };
  };

  const interrupted = begin();
  assert.equal(interrupted.watch.check(), false);
  interrupted.state.owner = false;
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
}
