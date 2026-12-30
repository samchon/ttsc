import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { getWatchBroker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/getWatchBroker";
import { openBrokeredWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/openBrokeredWatch";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { supplyHelperProcess } from "../../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies a watch whose request the watch process refuses fails in the same
 * turn, and that a full backlog refuses nothing.
 *
 * A compile waits for its watches. No answer can come to a refused request, so
 * a wait for one only holds the compile. Node reports a backlog of the macOS
 * channel with the same `false` as a closed channel, but still delivers.
 *
 * 1. Open a watch over an ended request stream and over a closed channel. Assert
 *    the failure before any later turn, and that nothing stays pending.
 * 2. Open and drain a watch over a channel with a full backlog, answer both
 *    requests, and assert that both hold.
 *
 * @evidence contracts/testing.md#behavioral-verification The real broker and the real opening run over a supplied process. Its stream is ended by its own method, and its channel answers as Node's does.
 * @evidence contracts/testing.md#independent-expectations Node documents that `send` returns false for a closed channel and for a backlog past its threshold. An ended stream takes no line.
 * @evidence contracts/testing.md#distinguishing-cases Both transports refuse, and the same `false` comes from an open channel. The opening and the drain read it apart.
 * @evidence contracts/testing.md#execution-ownership One in-process unit for Windows and macOS on every system. No process runs, no wait ends by time, and the holder of the process is restored.
 */
export async function test_a_refused_watch_request_ends_its_opening_at_once(): Promise<void> {
  const previous = WATCH_BROKER.current;
  const ledger = new TestFailureLedger();
  const open = (
    platform: "darwin" | "win32",
    prepare: (
      child: ReturnType<typeof supplyHelperProcess>["children"][0],
    ) => void,
  ) => {
    WATCH_BROKER.current = undefined;
    const processes = supplyHelperProcess();
    const broker = getWatchBroker({
      execPath: "/supplied/node",
      fseventsBinding: () => "/supplied/fsevents.js",
      platform,
      resolveBinary: () => "/supplied/ttsc-refused-request",
      spawn: processes.spawn,
      warnMissingBinding: () => assert.fail("the binding is supplied"),
    });
    const child = processes.children[0]!;
    prepare(child);
    let failures = 0;
    const watch = openBrokeredWatch([{ directory: path.resolve("/watched") }], {
      allEvents: true,
      drains: true,
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      sink: {
        event: () => undefined,
        failed: () => void (failures += 1),
        gap: () => undefined,
        unattributed: () => undefined,
        unproven: () => undefined,
      },
    });
    return { broker, child, failures: () => failures, watch };
  };
  try {
    for (const [name, platform, prepare] of [
      ["an ended request stream", "win32", (child) => child.stdin.end()],
      [
        "a closed channel",
        "darwin",
        (child) =>
          Object.assign(child, {
            connected: false,
            disconnect: () => undefined,
            send: () => false,
          }),
      ],
    ] as [string, "darwin" | "win32", Parameters<typeof open>[1]][])
      await ledger.rowAsync(name, async () => {
        const { broker, failures, watch } = open(platform, prepare);
        try {
          assert.equal(failures(), 1, "a refused request fails its watch");
          await watch.ready;
          assert.equal(failures(), 1, "it is told once");
          assert.equal(broker.registrations.size, 0);
          assert.equal(broker.pendingRegistrations, 0);
          assert.equal(WATCH_BROKER.current, undefined);
        } finally {
          watch.close();
        }
      });
    await ledger.rowAsync("a full backlog", async () => {
      const sent: { id: number; op: string }[] = [];
      const { child, failures, watch } = open("darwin", (child) =>
        Object.assign(child, {
          connected: true,
          disconnect: () => undefined,
          send: (message: (typeof sent)[number]) => {
            sent.push(message);
            return false;
          },
        }),
      );
      try {
        assert.equal(failures(), 0, "a backlog refuses no opening");
        child.emit("message", { id: sent[0]!.id, ready: true });
        await watch.ready;
        const drained = watch.drain();
        assert.deepEqual(
          sent.map(({ op }) => op),
          ["add", "drain"],
        );
        child.emit("message", { drained: true, id: sent[1]!.id });
        assert.equal(await drained, true, "a backlog refuses no drain");
        assert.equal(failures(), 0);
      } finally {
        watch.close();
      }
    });
  } finally {
    WATCH_BROKER.current = previous;
  }
  ledger.throwIfFailed("a request to the watch process");
}
