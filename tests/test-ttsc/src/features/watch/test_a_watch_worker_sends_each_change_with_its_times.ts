import assert from "node:assert/strict";

import { nextTurn, openWatchWorker } from "../../internal/authorWatchChannel";

/**
 * Verifies the worker's end of a watch sends each change with the times it was
 * told, and the watched roots only to a launcher that listens for them.
 *
 * The launcher decides by the times whether a build may have read a file
 * (samchon/ttsc#3903). Roots that nobody listens for would be collected and
 * copied for nothing (samchon/ttsc#3119).
 *
 * 1. Open without a listener for the roots: the topology is given none, and a
 *    root that could not be watched is told all the same.
 * 2. Open with one: the roots are sent.
 * 3. Tell of a rewritten file with one time and with two, and of a changed input
 *    with none, one and two: exactly the told times are sent.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual worker entry serves an authored topology, and the case reads what it posts and closes.
 * @evidence contracts/testing.md#independent-expectations Roots and times are authored literals, and each expected message restates them.
 * @evidence contracts/testing.md#distinguishing-cases A launcher with and one without a listener, and the same change with no time, one time and two.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no thread, compiler, watcher or timer starts.
 */
export async function test_a_watch_worker_sends_each_change_with_its_times(): Promise<void> {
  let closes = 0;
  const quiet = openWatchWorker(
    { close: () => void ++closes },
    { cwd: "/", files: [], reportRoots: false },
  );
  assert.equal(
    quiet.tell.onProjectInputWatchRoots,
    undefined,
    "worker subscribed to roots without a listener",
  );
  quiet.tell.onProjectInputWatchUnavailable!(["/missing"]);
  assert.deepEqual(quiet.port.posted, [
    { event: "unavailable", roots: ["/missing"] },
  ]);
  quiet.port.ask({ id: 1, method: "close" });
  await nextTurn();
  assert.equal(quiet.port.closed, 1);
  quiet.port.emit("close");
  assert.equal(closes, 1);

  const { port, tell } = openWatchWorker(
    {},
    { cwd: "/", files: [], reportRoots: true },
  );
  const edit = { kind: "compiler", path: "/project/main.ts" } as const;
  tell.onProjectInputWatchRoots!(["/a", "/b"]);
  tell.onRewrite!(edit, 5);
  tell.onRewrite!(edit, 5, 9);
  tell.onInputChange(edit);
  tell.onInputChange(edit, 5);
  tell.onInputChange(edit, 5, 9);
  assert.deepEqual(port.posted, [
    { event: "roots", roots: ["/a", "/b"] },
    { change: edit, changedAt: 5, event: "rewrite" },
    { change: edit, changedAt: 5, event: "rewrite", seenAt: 9 },
    ...[{}, { changedAt: 5 }, { changedAt: 5, seenAt: 9 }].map((times) => ({
      ...times,
      change: edit,
      event: "input",
      membershipRevision: 0,
    })),
  ]);
}
