import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { TtscGraphPeer } from "../../../../packages/graph/src/model/TtscGraphPeer";
import {
  type SuppliedChild,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

/**
 * Verifies a refused start is told to the owner of the peer and does not end
 * it.
 *
 * Without a free file descriptor, Node returns a child that has neither a
 * process id nor streams, and tells the error later. A peer that reads the
 * streams at once ends the graph server with a type error (samchon/ttsc#3626).
 *
 * 1. Open a peer over such a child, and send it a request.
 * 2. Tell the error as Node does, and require it once, as the loss.
 *
 * @evidence contracts/testing.md#behavioral-verification The production peer is opened over the child, and the return of the call, the events and the signals are observed.
 * @evidence contracts/testing.md#independent-expectations The child has the members that Node leaves on it after EMFILE, and the message is the one that Node gives.
 * @evidence contracts/testing.md#distinguishing-cases Only a peer that needs no stream and no process id passes. The ends of started programs have a unit of their own.
 * @evidence contracts/testing.md#execution-ownership An in-process event emitter; nothing is started and no time passes.
 */
export async function test_ttscgraph_peer_tells_a_refused_start(): Promise<void> {
  const signals: unknown[] = [];
  const refused = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null,
    kill: (signal?: string) => signals.push(signal) > 0,
    unref: () => undefined,
  });
  const { host } = suppliedGraphHost({
    temporary: "",
    spawn: () => refused as unknown as SuppliedChild,
  });
  const events: string[] = [];
  assert.doesNotThrow(() => {
    const peer = TtscGraphPeer.open(
      { binary: "/producer", args: [], name: "producer", stderr: "tail" },
      {
        line: (line) => events.push(line),
        failed: (error) => events.push(`failed: ${error.message}`),
      },
      host,
    );
    peer.write("request");
  }, "a refused start ended its caller");
  await settle();
  assert.deepEqual(events, [], "a loss was told without a cause");
  refused.exitCode = -24;
  refused.emit("error", new Error("spawn EMFILE"));
  refused.emit("close", -24, null);
  await settle();
  assert.deepEqual(events, ["failed: spawn EMFILE"]);
  assert.deepEqual(signals, []);
}
