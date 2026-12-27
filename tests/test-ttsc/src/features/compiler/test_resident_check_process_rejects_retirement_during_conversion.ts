import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { ResidentCheckProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";

/**
 * Verifies that a check request cannot enter a client retired by conversion.
 *
 * A late request would have no reply and no later rejection.
 *
 * 1. Leave one request waiting and retire the client from the next payload.
 * 2. Require one retirement command, no second request and the same rejection for
 *    both callers and a later one.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual client posts commands to an in-process owner and rejects callers through its public API.
 * @evidence contracts/testing.md#independent-expectations The expected command order and failure come from the authored retirement.
 * @evidence contracts/testing.md#distinguishing-cases A waiting caller, one converting and a later caller reach retirement at three different points.
 * @evidence contracts/testing.md#execution-ownership The case owns the event emitter and starts no worker or child.
 */
export async function test_resident_check_process_rejects_retirement_during_conversion(): Promise<void> {
  const commands: string[] = [];
  const owner = Object.assign(new EventEmitter(), {
    postMessage: ({ kind }: { kind: string }) => commands.push(kind),
    unref: () => {},
  });
  const client = new ResidentCheckProcess(
    { args: [], binary: "/host", cwd: "/x", env: {} },
    owner as never,
  );
  const waiting = client.request({});
  const converting = client.request({
    get changed() {
      client.dispose();
      return ["a.ts"];
    },
  });
  const outcomes = Promise.allSettled([
    waiting,
    converting,
    client.request({}),
  ]);
  owner.emit("message", { kind: "terminal" });
  owner.emit("exit", 0);
  assert.deepEqual(
    commands,
    ["start", "request", "retire"],
    "check request followed retirement",
  );
  const results = await outcomes;
  const first = results[0]!;
  assert.ok(first.status === "rejected");
  assert.match(String(first.reason), /host disposed$/);
  for (const result of results) {
    assert.ok(result.status === "rejected");
    assert.equal(result.reason, first.reason);
  }
}
