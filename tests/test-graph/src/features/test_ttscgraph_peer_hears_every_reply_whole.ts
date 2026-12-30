import assert from "node:assert/strict";

import { TtscGraphPeer } from "../../../../packages/graph/src/model/TtscGraphPeer";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import {
  SuppliedChild,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

/**
 * Verifies a reply that a program sent in time arrives, and arrives in one
 * piece.
 *
 * Node can tell the exit of a program before its pipes are read. A loss told
 * then drops an answer that already lay in the pipe, and a line cut at another
 * character than `\n` is refused as malformed (samchon/ttsc#4047).
 *
 * 1. End a program, print its last reply behind the exit, and require the reply
 *    before the loss.
 * 2. Print a line that holds a lone `\r` and U+2028, and require it whole.
 *
 * @evidence contracts/testing.md#behavioral-verification The production peer reads Node streams, and the order and the text of the delivered events are observed.
 * @evidence contracts/testing.md#independent-expectations Node documents that the streams of a child may still be open at its exit, and `JSON.stringify` leaves U+2028 as it is.
 * @evidence contracts/testing.md#distinguishing-cases A peer that takes the exit for the loss reverses the two events, and one that cuts lines as `node:readline` does delivers more than one line.
 * @evidence contracts/testing.md#execution-ownership In-process streams; nothing is started and no time passes.
 */
export async function test_ttscgraph_peer_hears_every_reply_whole(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("the last reply", async () => {
    const { child, events } = open();
    child.exit(0);
    await settle();
    child.stdout.write('{"id":1}\n');
    await settle();
    child.close(0);
    await settle();
    assert.deepEqual(
      events,
      ['{"id":1}', "lost"],
      "a reply behind the exit came too late",
    );
  });
  await ledger.rowAsync("a line with other line ends in it", async () => {
    const { child, events } = open();
    child.stdout.write("a\rb\u2028c\n");
    await settle();
    assert.deepEqual(events, ["a\rb\u2028c"], "a reply was cut in two");
  });
  ledger.throwIfFailed("replies of a program");
}

/** Open a peer over a supplied program, recording its events. */
function open() {
  const child = new SuppliedChild();
  const { host } = suppliedGraphHost({ temporary: "", spawn: () => child });
  const events: string[] = [];
  TtscGraphPeer.open(
    { binary: "/producer", args: [], name: "producer", stderr: "tail" },
    { line: (line) => events.push(line), failed: () => events.push("lost") },
    host,
  );
  return { child, events };
}
