import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import { LineRequests } from "../../../../../packages/ttsc/src/system/process/LineRequests";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies each reply reaches the request that was asked at its place, also
 * when a caller left, and that the end of the queue leaves nobody waiting.
 *
 * A reply names no request. One place too many or too few hands a file the text
 * of another file.
 *
 * 1. Answer many requests while others are added, with an error among the replies.
 *    Each caller gets its own, and a reply nobody asked for is refused.
 * 2. Cancel the second of three requests. Its reply is used up by its place, and
 *    the third gets its own.
 * 3. Retire the others from within a cancellation: the caller that left has its
 *    reason and the others have theirs. Later requests are refused with the
 *    first reason.
 * 4. No signal keeps a listener, however its request ended.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual queue settles promises that the case observes, together with the listeners of each signal.
 * @evidence contracts/testing.md#independent-expectations Every request has a number of its own and is answered with it, so a shifted reply shows as another number.
 * @evidence contracts/testing.md#distinguishing-cases A queue that drops the place of a cancelled request passes until a reply follows it, which row 2 sends. Cutting the used part wrongly shows only among many requests, as in row 1.
 * @evidence contracts/testing.md#execution-ownership A source unit without files, processes and timers.
 */
export async function test_line_requests_give_each_reply_to_its_own_place(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("replies in order", keepsOrder);
  await failures.rowAsync("a cancelled request", keepsPlaces);
  await failures.rowAsync("the end of the queue", ends);
  failures.throwIfFailed("a reply left its place");
}

async function keepsOrder(): Promise<void> {
  const queue = new LineRequests<number, string>();
  const refused = new Error("reply 5 was wrong");
  const asked: Promise<unknown>[] = [];
  const ask = (): void => {
    const number = asked.length;
    asked.push(queue.add(number).catch((error: unknown) => error));
  };
  assert.equal(queue.answer("early"), false);
  let answered = 0;
  // Two are added for each reply, so the queue is cut while others wait.
  for (let round = 0; round < 20; ++round) {
    ask();
    ask();
    assert.equal(queue.current, answered);
    assert.equal(
      queue.answer(answered === 5 ? refused : `reply ${answered}`),
      true,
    );
    ++answered;
    assert.equal(queue.size, asked.length - answered);
  }
  for (; answered < 40; ++answered) queue.answer(`reply ${answered}`);
  assert.deepEqual([queue.size, queue.current], [0, undefined]);
  assert.equal(queue.answer("late"), false);
  assert.deepEqual(
    await Promise.all(asked),
    Array.from({ length: 40 }, (_, number) =>
      number === 5 ? refused : `reply ${number}`,
    ),
  );
}

async function keepsPlaces(): Promise<void> {
  const queue = new LineRequests<string, string>();
  const left = new Error("the caller left");
  const caller = new AbortController();
  let cancelled = 0;
  const cancel: LineRequests.Cancel = {
    signal: caller.signal,
    reason: () => left,
    cancelled: () => void ++cancelled,
  };
  const first = queue.add("a");
  const second = queue.add("b", cancel);
  const third = queue.add("c");
  caller.abort();
  await assert.rejects(second, (error) => error === left);
  assert.deepEqual([queue.size, cancelled], [3, 1]);
  queue.answer("A");
  assert.equal(queue.current, "b", "a reply is still owed to this place");
  queue.answer("B");
  queue.answer("C");
  assert.deepEqual([await first, await third], ["A", "C"]);

  // This request is never sent, so it takes no place.
  await assert.rejects(queue.add("d", cancel), (error) => error === left);
  assert.deepEqual([queue.size, cancelled], [0, 1]);

  const patient = new AbortController();
  const answered = queue.add("e", { ...cancel, signal: patient.signal });
  queue.answer("E");
  assert.equal(await answered, "E");
  assert.equal(getEventListeners(patient.signal, "abort").length, 0);
  patient.abort();
  assert.equal(cancelled, 1, "an answered request was cancelled");
}

async function ends(): Promise<void> {
  const queue = new LineRequests<string, string>();
  const left = new Error("the caller left");
  const over = new Error("the host was retired");
  const caller = new AbortController();
  const other = new AbortController();
  const outcomes = Promise.all(
    [
      queue.add("a", {
        signal: other.signal,
        reason: () => left,
        cancelled: () => assert.fail("nobody cancelled this request"),
      }),
      queue.add("b", {
        signal: caller.signal,
        reason: () => left,
        cancelled: () => void queue.retire(over),
      }),
      queue.add("c"),
    ].map((reply) => reply.catch((error: unknown) => error)),
  );
  assert.equal(queue.failure, undefined);
  caller.abort();
  assert.deepEqual(await outcomes, [over, left, over]);
  assert.equal(queue.retire(new Error("a second reason")), false);
  assert.equal(queue.failure, over);
  assert.deepEqual([queue.size, queue.answer("late")], [0, false]);
  await assert.rejects(queue.add("d"), (error) => error === over);
  assert.equal(getEventListeners(other.signal, "abort").length, 0);
}
