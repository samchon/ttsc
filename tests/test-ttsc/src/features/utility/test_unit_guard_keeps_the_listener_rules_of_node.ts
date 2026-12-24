import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";

/**
 * Verifies a listener behaves under the unit guard as Node documents it.
 *
 * The guard gives an emitter another function than the case added, so a case
 * could no longer remove, list or reuse its own listener (samchon/ttsc#2889).
 *
 * 1. Add one function to an emitter in every way, and list, call and remove it by
 *    the function itself.
 * 2. Add a function and an object to an event target, twice, for one event, for
 *    the capture phase and until a signal, and remove them.
 *
 * @evidence contracts/testing.md#behavioral-verification The case runs in a unit worker, whose installed guard has replaced the functions of both prototypes.
 * @evidence contracts/testing.md#independent-expectations Node documents the order, `listeners`, `rawListeners`, `once`, the receiver and the removal of one instance; the DOM standard says that a target keeps one entry per listener and phase and calls `handleEvent` on its object.
 * @evidence contracts/testing.md#distinguishing-cases A listener added twice, one that runs once, a removal before and after it ran, a function against an object, and one phase against the other differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit. Whose deed a listener does belongs to test_unit_worker_isolates_and_reports_each_file.
 */
export async function test_unit_guard_keeps_the_listener_rules_of_node(): Promise<void> {
  // 1.
  const emitter = new EventEmitter();
  const seen: unknown[] = [];
  const see = function (this: unknown, ...args: unknown[]): void {
    assert.equal(this, emitter);
    seen.push(...args);
  };
  const first = (): void => void seen.push("first");
  emitter.on("event", see);
  emitter.addListener("event", see);
  emitter.prependListener("event", first);
  assert.deepEqual(emitter.listeners("event"), [first, see, see]);
  assert.equal(emitter.listenerCount("event", see), 2);
  emitter.emit("event", 1, 2);
  assert.deepEqual(seen.splice(0), ["first", 1, 2, 1, 2]);
  emitter.off("event", see);
  assert.deepEqual(emitter.listeners("event"), [first, see]);
  emitter.removeListener("event", see);
  emitter.removeListener("event", first);
  assert.equal(emitter.listenerCount("event"), 0);

  emitter.once("event", see);
  emitter.prependOnceListener("event", first);
  assert.deepEqual(emitter.listeners("event"), [first, see]);
  const [raw] = emitter.rawListeners("event") as (Function & {
    listener?: unknown;
  })[];
  assert.equal(raw!.listener, first);
  emitter.emit("event", 3);
  emitter.emit("event", 4);
  assert.deepEqual(seen.splice(0), ["first", 3]);
  emitter.once("event", see);
  emitter.off("event", see);
  assert.equal(emitter.emit("event", 5), false);
  const removed: unknown[] = [];
  emitter.on("removeListener", (type, listener) =>
    removed.push(type, listener),
  );
  emitter.once("event", first);
  emitter.emit("event");
  assert.deepEqual(removed, ["event", first]);
  assert.deepEqual(seen.splice(0), ["first"]);
  const waited = once(emitter, "event");
  emitter.emit("event", 6);
  assert.deepEqual(await waited, [6]);
  assert.throws(() => emitter.on("event", undefined as never), {
    code: "ERR_INVALID_ARG_TYPE",
  });
  assert.throws(() => emitter.once("event", undefined as never), {
    code: "ERR_INVALID_ARG_TYPE",
  });

  // 2.
  const target = new EventTarget();
  const send = (): unknown[] => {
    target.dispatchEvent(new Event("event"));
    return seen.splice(0);
  };
  const hear = function (this: unknown, event: Event): void {
    assert.equal(this, target);
    seen.push(event.type);
  };
  const object = {
    handleEvent(event: Event): void {
      assert.equal(this, object);
      seen.push(`object ${event.type}`);
    },
  };
  for (const listener of [hear, hear, object, object])
    target.addEventListener("event", listener);
  assert.deepEqual(send(), ["event", "object event"]);
  target.addEventListener("event", hear, true);
  assert.equal(send().length, 3);
  target.removeEventListener("event", hear);
  target.removeEventListener("event", object);
  assert.deepEqual(send(), ["event"]);
  // Node reads the phase of a removal from an object only.
  target.removeEventListener("event", hear, { capture: true });
  assert.deepEqual(send(), []);

  target.addEventListener("event", hear, { once: true });
  assert.deepEqual([...send(), ...send()], ["event"]);
  const controller = new AbortController();
  target.addEventListener("event", hear, { signal: controller.signal });
  assert.deepEqual(send(), ["event"]);
  controller.abort();
  target.removeEventListener("event", object);
  assert.deepEqual(send(), []);
}
