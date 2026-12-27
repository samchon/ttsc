import assert from "node:assert/strict";
import type inspector from "node:inspector";
import { Session } from "node:inspector/promises";
import { isMainThread } from "node:worker_threads";

import { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
import { guardUnitProfiles } from "../../../../utils/src/internal/guardUnitProfiles";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies that no case counts calls in the thread that later cases share.
 *
 * V8 counts per isolate. A count started or stopped there takes away what the
 * unit coverage counted, and nothing would fail.
 *
 * 1. Guard a session class of its own: the command that starts a count is refused
 *    with the case's name, and any other command arrives with its arguments.
 * 2. Start a count in the thread that `runCoverageCase` gives this case.
 *
 * @evidence contracts/testing.md#behavioral-verification The guard replaces the method of a class the case supplies, and the case posts commands as a profiling case does. The real session of an isolated thread answers.
 * @evidence contracts/testing.md#independent-expectations The Chrome DevTools Protocol names the command that starts precise coverage. The refusal's text is a literal.
 * @evidence contracts/testing.md#distinguishing-cases Another command of the same domain passes with its arguments and receiver. The installation in the worker's own thread proves itself before the first case, and the isolated thread is not guarded.
 * @evidence contracts/testing.md#execution-ownership An in-process unit in a thread of its own, which owns and ends its count.
 */
export async function test_unit_guard_counts_calls_only_in_a_thread_of_its_own(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);

  const posted: unknown[][] = [];
  class Recorded {
    public post(...command: unknown[]): void {
      posted.push([this, ...command]);
    }
  }
  const { enter, refuse } = createUnitRefusals(() => undefined);
  guardUnitProfiles(
    { Session: Recorded as unknown as typeof inspector.Session },
    refuse,
  );
  const refusals = enter("test_shared");
  const session = new Recorded();
  assert.throws(
    () => session.post("Profiler.startPreciseCoverage", { callCount: true }),
    {
      message:
        "A unit case must not count calls outside runCoverageCase: test_shared",
    },
  );
  assert.deepEqual(refusals(), ["count calls outside runCoverageCase"]);
  const options = { depth: 1 };
  session.post("Profiler.enable", options);
  assert.equal(posted.length, 1);
  assert.equal(posted[0]![0], session);
  assert.deepEqual(posted[0]!.slice(1), ["Profiler.enable", options]);

  const own = new Session();
  own.connect();
  try {
    await own.post("Profiler.enable");
    await own.post("Profiler.startPreciseCoverage", { callCount: true });
    const { result } = await own.post("Profiler.takePreciseCoverage");
    assert.ok(result.length > 0);
  } finally {
    own.disconnect();
  }
}
