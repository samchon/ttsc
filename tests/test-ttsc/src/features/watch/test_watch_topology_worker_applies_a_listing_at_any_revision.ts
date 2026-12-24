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
 * that build imported unwatched. A report applied at its revision carries the
 * time that revision began, which precedes the build's reads, and the time its
 * own build began (samchon/ttsc#2305).
 *
 * 1. Serve a recording topology whose membership revision is 5, begun at a fixed
 *    time.
 * 2. Send a report at revision 4, then twice that it did not change, at revision 4
 *    and 5 (samchon/ttsc#2840), with a thrown build's refresh at revision 4
 *    between the two. Send a report at revision 5, and a refresh a reporting
 *    build follows.
 * 3. Require the topology to see the first list at revision 5 alone, and every
 *    other refresh but the stale ones, each with its mode, and only the reports
 *    with the revision's time and their build's.
 *
 * @evidence contracts/testing.md#behavioral-verification The production worker dispatcher serves real MessagePort requests; the recording topology observes which refreshes reach the core.
 * @evidence contracts/testing.md#independent-expectations The expected calls follow from the protocol: a report needs its revision, a listing carries none.
 * @evidence contracts/testing.md#distinguishing-cases A stale report, a stale refresh without a report and a current report separate what the revision guards from what it does not; the thrown build's and the startup refresh's modes reach the core unchanged, and only the applied report carries the revision's time.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one in-process MessageChannel and closes it; no worker thread, watcher or compiler starts.
 */
export async function test_watch_topology_worker_applies_a_listing_at_any_revision(): Promise<void> {
  const calls: string[] = [];
  const topology = {
    refresh: (
      notify: boolean,
      programFiles?: readonly string[],
      mode?: string,
      readSince?: number,
      startedAt?: number,
    ) => {
      calls.push(
        `${notify} ${(programFiles ?? []).join(",")} ${mode ?? "default"} ${readSince ?? "-"} ${startedAt ?? "-"}`,
      );
    },
    close: () => undefined,
  } as unknown as WatchTopology;
  const channel = new MessageChannel();
  serveWatchTopologyWorker(
    topology,
    channel.port1,
    () => ({ revision: 5, since: 1_000 }),
    () => undefined,
    () => undefined,
  );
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
    await send(5, {
      expectedMembershipRevision: 4,
      method: "refresh",
      notify: true,
      programFiles: "unchanged",
    });
    await send(2, {
      expectedMembershipRevision: 4,
      method: "refresh",
      mode: "reportFailed",
      notify: true,
    });
    await send(6, {
      expectedMembershipRevision: 5,
      method: "refresh",
      notify: true,
      programFiles: "unchanged",
      startedAt: 1_500,
    });
    await send(3, {
      expectedMembershipRevision: 5,
      method: "refresh",
      notify: true,
      programFiles: ["current.ts"],
      startedAt: 2_000,
    });
    await send(4, {
      method: "refresh",
      mode: "reportFollows",
      notify: false,
    });
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
  assert.deepEqual(calls, [
    "true  reportFailed - -",
    "true stale.ts default 1000 1500",
    "true current.ts default 1000 2000",
    "false  reportFollows - -",
  ]);
}
