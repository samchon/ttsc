import assert from "node:assert/strict";
import { MessageChannel } from "node:worker_threads";

import type { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import type { WatchTopologyWorkerProtocol } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { serveWatchTopologyWorker } from "../../../../../packages/ttsc/src/launcher/internal/watch/serveWatchTopologyWorker";

/**
 * Verifies the topology worker drops a build's report from an older membership
 * revision, yet applies a listing at any revision (samchon/ttsc#2016).
 *
 * The revision keeps a report built before a newer membership notification from
 * overwriting it. A refresh without a report, as after a thrown build, lists
 * the current state, and skipping it at a moved revision could leave a file
 * that build imported unwatched.
 *
 * 1. Serve a recording topology whose membership revision is 5.
 * 2. Send a report at revision 4, a thrown build's refresh at revision 4, and a
 *    report at revision 5.
 * 3. Require the topology to see exactly the second and third.
 *
 * @evidence contracts/testing.md#behavioral-verification The production worker dispatcher serves real MessagePort requests; the recording topology observes which refreshes reach the core.
 * @evidence contracts/testing.md#independent-expectations The expected calls follow from the protocol: a report needs its revision, a listing carries none.
 * @evidence contracts/testing.md#distinguishing-cases A stale report, a stale refresh without a report and a current report separate what the revision guards from what it does not.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one in-process MessageChannel and closes it; no worker thread, watcher or compiler starts.
 */
export async function test_watch_topology_worker_applies_a_listing_at_any_revision(): Promise<void> {
  const calls: string[] = [];
  const topology = {
    refresh: (
      notify: boolean,
      programFiles?: readonly string[],
      mode?: string,
    ) => {
      calls.push(
        `${notify} ${(programFiles ?? []).join(",")} ${mode ?? "default"}`,
      );
    },
    close: () => undefined,
  } as unknown as WatchTopology;
  const channel = new MessageChannel();
  serveWatchTopologyWorker(topology, channel.port1, () => 5);
  const replies = new Map<number, PromiseWithResolvers<void>>();
  channel.port2.on("message", (reply: { id: number; ok: boolean }) => {
    replies.get(reply.id)?.resolve();
  });
  const send = (
    id: number,
    operation: WatchTopologyWorkerProtocol.Operation,
  ): Promise<void> => {
    const reply = Promise.withResolvers<void>();
    replies.set(id, reply);
    channel.port2.postMessage({ id, ...operation });
    return reply.promise;
  };
  try {
    await send(1, {
      expectedMembershipRevision: 4,
      method: "refresh",
      notify: true,
      programFiles: ["stale.ts"],
    });
    await send(2, {
      expectedMembershipRevision: 4,
      method: "refresh",
      notify: true,
    });
    await send(3, {
      expectedMembershipRevision: 5,
      method: "refresh",
      notify: true,
      programFiles: ["current.ts"],
    });
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
  assert.deepEqual(calls, ["true  default", "true current.ts default"]);
}
