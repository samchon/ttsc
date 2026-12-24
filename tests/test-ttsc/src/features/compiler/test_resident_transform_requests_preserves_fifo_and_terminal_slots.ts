import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import type { ResidentReplyKind } from "../../../../../packages/ttsc/src/compiler/internal/ResidentReplyKind";
import { ResidentTransformRequests } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformRequests";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a reply line settles the slot it answers, and only what answers its
 * operation.
 *
 * Replies carry no request name, so a line taken by the wrong slot shifts every
 * later answer. A reply of another shape hands `undefined` to a bundler as the
 * text of a file.
 *
 * 1. Give every reply shape to a transform and to an update slot, with a second
 *    slot behind it that must keep its place.
 * 2. Retire a stream on a line that is no reply, or on one nobody asked for.
 * 3. Settle, retire and cancel twice, and read the state a callback sees.
 *
 * @evidence contracts/testing.md#behavioral-verification The production queue and its reply admission take authored lines; promise outcomes, the current slot, the terminal error and the signal's listeners are observed.
 * @evidence contracts/testing.md#independent-expectations The protocol decides each row: a boolean `found`, with text only when it is true, answers a transform and a boolean `updated` answers an update.
 * @evidence contracts/testing.md#distinguishing-cases Empty and absent text, look-alike strings, the other operation's reply and unrelated fields; malformed, non-object, blank and unsolicited lines; the first of two terminal errors and of two settlements.
 * @evidence contracts/testing.md#execution-ownership A unit without a host. The bytes, writes and ends of a host belong to test_resident_transform_process_settles_every_request_when_its_host_ends.
 */
export async function test_resident_transform_requests_preserves_fifo_and_terminal_slots(): Promise<void> {
  const ledger = new TestFailureLedger();
  const events: string[] = [];
  const slot = (
    core: ResidentTransformRequests,
    kind: ResidentReplyKind,
    name: string,
    signal?: AbortSignal,
  ) => {
    let pending!: ReturnType<ResidentTransformRequests["add"]>;
    const result = new Promise<Record<string, unknown>>((resolve, reject) => {
      pending = core.add(
        kind,
        (value) => {
          events.push(`resolve:${name}`);
          resolve(value);
        },
        (error) => {
          // What a reentrant caller sees while its request is rejected.
          events.push(
            `reject:${name}:${core.failure?.message ?? "open"}:${
              core.current() === undefined ? "empty" : "waiting"
            }`,
          );
          reject(error);
        },
        signal,
        () => events.push(`abort:${name}`),
      );
    }).catch((error: unknown) => error);
    return { pending, result };
  };

  // 1. Which reply answers which operation.
  for (const [reply, transform, update] of [
    [{}, false, false],
    [{ typescript: "", found: false }, true, false],
    [{ found: false }, true, false],
    [{ found: false, typescript: null }, true, false],
    [{ found: true }, false, false],
    [{ found: true, typescript: 42 }, false, false],
    [{ found: true, typescript: "" }, true, false],
    [{ found: true, typescript: "x", extra: "retained" }, true, false],
    [{ found: "false", typescript: "x" }, false, false],
    [{ updated: true }, false, true],
    [{ updated: false }, false, true],
    [{ updated: "false" }, false, false],
  ] as const)
    for (const [kind, admitted] of [
      ["transform", transform],
      ["update", update],
    ] as const) {
      const line = JSON.stringify(reply);
      await ledger.rowAsync(`${kind}: ${line}`, async () => {
        const core = new ResidentTransformRequests();
        const first = slot(core, kind, "first");
        const second = slot(core, "update", "second");
        assert.equal(core.accept(" \t\r\n "), false);
        assert.equal(
          core.current(),
          first.pending,
          "a blank line answers none",
        );
        assert.equal(core.accept(` ${line} `), false);
        assert.equal(core.current(), second.pending);
        assert.equal(core.failure, undefined);
        const result = await first.result;
        if (admitted) assert.deepEqual(result, reply);
        else
          assert.equal(
            (result as Error).message,
            `ttsc: resident transform host sent an invalid ${kind} reply: ${line}`,
          );
      });
    }

  // 2. Lines that leave no slot in its place.
  for (const [line, echoed] of [
    ["{not json", "{not json"],
    ["[]", "[]"],
    ["42", "42"],
    ['"str"', '"str"'],
    ["true", "true"],
    ["null", "null"],
    ["x".repeat(201), `${"x".repeat(200)}…`],
  ] as const)
    await ledger.rowAsync(`malformed: ${line}`, async () => {
      const core = new ResidentTransformRequests();
      const slots = [
        slot(core, "transform", "first"),
        slot(core, "update", "second"),
      ];
      assert.equal(core.accept(line), true);
      const terminal = core.failure;
      assert.equal(
        terminal?.message,
        `ttsc: resident transform host sent a malformed reply: ${echoed}`,
      );
      for (const { result } of slots) assert.equal(await result, terminal);
      assert.equal(core.current(), undefined);
      assert.equal(core.accept('{"updated":true}'), false);
      assert.equal(core.accept("another malformed line"), false);
      assert.equal(core.failure, terminal, "the first failure stays");
    });
  ledger.throwIfFailed("reply lines");

  const unasked = new ResidentTransformRequests();
  assert.equal(unasked.accept("   "), false);
  assert.equal(unasked.accept('{"found":false}'), true);
  assert.match(String(unasked.failure), /sent an unsolicited reply$/);

  // 3. One settlement per slot, and one end of the stream.
  events.length = 0;
  const core = new ResidentTransformRequests();
  const controllers = Array.from({ length: 5 }, () => new AbortController());
  const slots = controllers.map(({ signal }, index) =>
    slot(core, "update", String(index), signal),
  );
  controllers[0]!.abort();
  assert.deepEqual(events.splice(0), ["abort:0"]);
  assert.equal(core.current(), slots[0]!.pending, "the transport decides");
  for (const index of [0, 1, 2]) {
    const { pending, result } = slots[index]!;
    assert.equal(core.current(), pending);
    core.settle(pending, { updated: true, index });
    core.settle(pending, new Error("a second settlement"));
    assert.deepEqual(await result, { updated: true, index });
  }
  const end = new Error("ended");
  assert.equal(core.retire(end), true);
  assert.equal(core.retire(new Error("later")), false);
  assert.equal(core.failure, end);
  assert.equal(await slots[3]!.result, end);
  assert.equal(await slots[4]!.result, end);
  for (const controller of controllers) {
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    controller.abort();
  }
  assert.deepEqual(events, [
    "resolve:0",
    "resolve:1",
    "resolve:2",
    "reject:3:ended:empty",
    "reject:4:ended:empty",
  ]);
}
