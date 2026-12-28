import assert from "node:assert/strict";

import { EvidenceBenchmarkRequestTable } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkRequestTable.ts";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies no request outlives an interrupted benchmark run (#3702).
 *
 * 1. Answer requests out of order, with an error, and with unknown IDs.
 * 2. Interrupt, answer one waiting request, and let the grace end.
 * 3. Close another connection without an interruption.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner sends every app-server request through this table and interrupts it with the run.
 * @evidence contracts/testing.md#independent-expectations An answer carries the ID of its request. A run that waits for a lost answer never releases its login.
 * @evidence contracts/testing.md#distinguishing-cases Of two requests that wait at the interruption, the answered one succeeds and the silent one fails. A later request is refused before the grace ends and is never sent.
 * @evidence contracts/testing.md#execution-ownership The case collects the messages in an array and ends the grace itself.
 */
export async function test_benchmark_pending_requests_end_with_the_run(): Promise<void> {
  const grace = 4_321;
  const sent: Record<string, unknown>[] = [];
  const table = new EvidenceBenchmarkRequestTable((message) => {
    sent.push(message);
  });

  const first = table.request("initialize", { a: 1 });
  const second = table.request("goal/get", {});
  const third = table.request("goal/set", {});
  assert.deepEqual(sent, [
    { method: "initialize", id: 1, params: { a: 1 } },
    { method: "goal/get", id: 2, params: {} },
    { method: "goal/set", id: 3, params: {} },
  ]);
  const refused = assert.rejects(third, (error) => {
    assert.deepEqual(error, { code: -1 });
    return true;
  });
  table.answer({ id: 9, result: "nobody" });
  table.answer({ id: "1", result: "text" });
  table.answer({ id: 3, error: { code: -1 } });
  table.answer({ id: 2, result: "second" });
  table.answer({ id: 1, result: "first" });
  table.answer({ id: 1, result: "again" });
  assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);
  await refused;

  const interruption = new Error("interrupted");
  const late = table.request("goal/get", {});
  const lost = assert.rejects(
    table.request("turn/interrupt", {}),
    (error) => error === interruption,
  );
  table.interrupt(interruption, grace);
  await assert.rejects(
    table.request("goal/set", {}),
    (error) => error === interruption,
  );
  assert.equal(sent.length, 5, "an interrupted run sent another request");
  table.answer({ id: 4, result: "late" });
  assert.equal(await late, "late", "an answer within the grace was refused");
  await expireTimer(grace);
  await lost;

  const other = new EvidenceBenchmarkRequestTable(() => {});
  const exit = new Error("exited");
  const waiting = assert.rejects(
    other.request("goal/get", {}),
    (error) => error === exit,
  );
  other.close(exit);
  await waiting;
  await assert.rejects(
    other.request("goal/get", {}),
    (error) => error === exit,
  );
}
