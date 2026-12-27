import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { MessageChannel } from "node:worker_threads";

import { AsyncWatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/AsyncWatchTopology";
import type { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "../../../../../packages/ttsc/src/launcher/internal/watch/serveWatchTopologyWorker";

/**
 * Verifies that both topology owners release a withdrawn list without losing
 * reuse across an ordinary omission (samchon/ttsc#3522).
 *
 * A launcher that still holds the old array can send a reuse marker for it.
 * A worker that still holds its copy can turn that marker into stale files.
 *
 * 1. Omit a report, then supply the same array and observe reuse.
 * 2. Withdraw at an older revision and send a reuse marker directly. Both
 *    refreshes must list. Repeat the withdrawal and offer the original array.
 * 3. Refuse a withdrawal before delivery, then omit a report. Require both
 *    owners to recover and reuse the next list.
 *
 * @evidence contracts/testing.md#behavioral-verification The launcher and worker dispatcher exchange real port messages. The endpoint records transfers and the core records applied reports.
 * @evidence contracts/testing.md#independent-expectations Authored arrays and the calls requiring independent listings determine both traces.
 * @evidence contracts/testing.md#distinguishing-cases Reuse after omission, reuse after withdrawal, a missed handoff, a stale revision and a replacement distinguish both owners' lifetimes.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns the channel and closes the client and both ports. No worker thread or watcher starts.
 */
export async function test_watch_topology_worker_releases_withdrawn_lists(): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  const applied: (readonly string[] | undefined)[] = [];
  const sent: unknown[] = [];
  let refuse = false;
  const endpoint = Object.assign(new EventEmitter(), {
    postMessage(request: WatchTopologyWorkerProtocol.Request) {
      if (refuse) throw new Error("missed handoff");
      if (request.method === "refresh") sent.push(request.programFiles);
      port2.postMessage(request);
    },
  });
  port2.on("message", (reply) => endpoint.emit("message", reply));
  port2.once("close", () => endpoint.emit("exit", 0));
  serveWatchTopologyWorker(
    {
      close: () => undefined,
      refresh: (_notify: boolean, files?: readonly string[]) => {
        applied.push(files);
      },
    } as unknown as WatchTopology,
    port1,
    () => ({ revision: 5, since: 100 }),
    () => undefined,
    () => undefined,
  );
  const topology = new AsyncWatchTopology(
    { cwd: "/", files: [] },
    {
      onError: (_location, error) => {
        throw error;
      },
      onFailure: (error) => {
        throw error;
      },
      onInputChange: () => assert.fail("unexpected edit"),
      onTopologyChange: () => assert.fail("unexpected topology change"),
    },
    () => endpoint as unknown as WatchTopologyWorkerProtocol.Endpoint,
  );
  const probe = async (): Promise<void> => {
    const answered = once(port2, "message");
    port2.postMessage({
      id: -1,
      method: "refresh",
      notify: true,
      programFiles: "unchanged",
    } satisfies WatchTopologyWorkerProtocol.Request);
    await answered;
  };
  try {
    const first = ["a.ts"];
    const next = ["b.ts"];
    await topology.refresh(true, first);
    await topology.refresh(true);
    await topology.refresh(true, first);
    assert.deepEqual(sent.splice(0), [first, undefined, "unchanged"]);
    assert.deepEqual(applied.splice(0), [first, undefined, first]);

    await topology.refresh(true, [], 4);
    await probe();
    assert.deepEqual(
      applied.splice(0),
      [undefined, undefined],
      "withdrawal and reuse without a list must both request a listing",
    );
    await topology.refresh(true, []);
    await topology.refresh(true, first);
    await topology.refresh(true, first);
    assert.deepEqual(sent.splice(0), [
      "withdrawn",
      undefined,
      first,
      "unchanged",
    ]);
    assert.deepEqual(applied.splice(0), [undefined, first, first]);

    refuse = true;
    await assert.rejects(topology.refresh(true, []), /missed handoff/);
    refuse = false;
    await topology.refresh(true);
    await probe();
    await topology.refresh(true, next);
    await topology.refresh(true, next);
    assert.deepEqual(sent, ["withdrawn", next, "unchanged"]);
    assert.deepEqual(applied, [undefined, undefined, next, next]);
  } finally {
    refuse = false;
    await topology.close();
    port1.close();
    port2.close();
  }
}
