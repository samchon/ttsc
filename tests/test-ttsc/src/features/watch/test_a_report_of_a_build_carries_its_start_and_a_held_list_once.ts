import assert from "node:assert/strict";

import { openWatchClient } from "../../internal/authorWatchChannel";

/**
 * Verifies the report of a build travels with its start, mode and revision, and
 * that a list the worker holds is not sent again (samchon/ttsc#2840).
 *
 * The list names every file of the program. Sent after each build, it costs a
 * large project a copy that tells nothing new.
 *
 * 1. Begin a build and report its files: the request names the start, the mode and
 *    the revision. Its rejection arrives as an Error.
 * 2. Refuse the delivery of another list: the worker does not hold it.
 * 3. Report that list repeatedly, a refresh without a list and an equal list of
 *    another identity. Only the list that the worker holds is a marker.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client reports to an authored worker, and the case reads the requests and the rejection.
 * @evidence contracts/testing.md#independent-expectations The lists are authored, and what the worker received last follows from their order. The start lies between two readings of the clock.
 * @evidence contracts/testing.md#distinguishing-cases A refused list beside a delivered one, a repeated list beside an equal one, and a refresh without a list between two reports of the same.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export async function test_a_report_of_a_build_carries_its_start_and_a_held_list_once(): Promise<void> {
  const { topology, worker } = openWatchClient({
    onTopologyChange: () => undefined,
  });
  worker.tell({ event: "topology", membershipRevision: 3 });
  const before = Date.now();
  assert.equal(topology.beginBuild(), 3);
  const after = Date.now();
  const refreshed = topology.refresh(true, ["a.ts"], 3, "reportFollows");
  const { startedAt, ...report } = worker.posted.at(-1) as unknown as {
    startedAt: number;
  };
  assert.deepEqual(report, {
    expectedMembershipRevision: 3,
    id: 1,
    method: "refresh",
    mode: "reportFollows",
    notify: true,
    programFiles: ["a.ts"],
  });
  assert.ok(startedAt >= before && startedAt <= after);
  worker.reject(new Error("refresh failed"));
  await assert.rejects(refreshed, (error: unknown) => {
    assert.ok(error instanceof Error, "a rejection is an Error");
    assert.equal(error.message, "refresh failed");
    return true;
  });

  // The worker keeps the list it received last, and only that one.
  const held = ["a.ts", "b.ts"];
  worker.refusal = new Error("cannot be cloned");
  await assert.rejects(topology.refresh(true, held), /cannot be cloned/);
  worker.refusal = undefined;
  worker.posted.length = 0;
  for (const files of [held, held, undefined, held, [...held], held]) {
    const applied = topology.refresh(true, files);
    worker.accept();
    await applied;
  }
  assert.deepEqual(
    worker.posted.map(
      (request) => request.method === "refresh" && request.programFiles,
    ),
    [held, "unchanged", undefined, "unchanged", held, held],
  );
}
