import assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import { isMainThread } from "node:worker_threads";

import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies a counting case reads only its own calls while the unit coverage
 * counts too, because V8 has one set of counts per thread.
 *
 * 1. Set `NODE_V8_COVERAGE` for the whole process, as the coverage run does for
 *    each worker, and keep it until the case's thread has ended.
 * 2. In the thread, call a function three times before the count and twice after
 *    it. Require two.
 *
 * @evidence contracts/testing.md#behavioral-verification The helper that every counting case runs in starts the thread, and V8 answers its count.
 * @evidence contracts/testing.md#independent-expectations The calls after the start of the count are written out, and two is their number.
 * @evidence contracts/testing.md#distinguishing-cases Node counts a thread from its start when the process has the variable, whatever variables the thread is given, and the case then reads five. The case sets the variable itself, so it does not depend on the coverage run.
 * @evidence contracts/testing.md#execution-ownership A worker runs one case at a time, so no other case sees the variable before it is restored. The thread owns and ends its count.
 */
export async function test_coverage_case_counts_no_call_from_before_its_count(): Promise<void> {
  if (isMainThread) {
    const inherited = process.env.NODE_V8_COVERAGE;
    process.env.NODE_V8_COVERAGE = TestProject.tmpdir("ttsc-inherited-count-");
    try {
      // The thread reads the variable of the process only while it starts.
      return await runCoverageCase(import.meta.url);
    } finally {
      if (inherited === undefined) delete process.env.NODE_V8_COVERAGE;
      else process.env.NODE_V8_COVERAGE = inherited;
    }
  }

  const session = new Session();
  session.connect();
  try {
    for (let call = 0; call < 3; ++call) countedProbe();
    await session.post("Profiler.enable");
    await session.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    for (let call = 0; call < 2; ++call) countedProbe();
    const { result } = await session.post("Profiler.takePreciseCoverage");
    assert.deepEqual(
      result
        .flatMap(({ functions }) => functions)
        .filter(({ functionName }) => functionName === "countedProbe")
        .map(({ ranges }) => ranges[0]!.count),
      [2],
      "the count holds calls from before it",
    );
  } finally {
    session.disconnect();
  }
}

function countedProbe(): number {
  return 1;
}
