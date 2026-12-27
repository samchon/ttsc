import assert from "node:assert/strict";
import path from "node:path";

import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { FakeFseventsBinding } from "../../internal/FakeFseventsBinding";

/**
 * Verifies one failing listener cannot silence a shared stream (#3200).
 *
 * 1. Have a listener retire a peer and throw before two other listeners.
 * 2. Deliver a change, a gap and a terminal failure on the same stream.
 * 3. Check failure order, late callbacks and opening the same root again.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual stream registry receives a binding's callbacks, including the callback that retires the stream.
 * @evidence contracts/testing.md#independent-expectations Three live listeners in registration order must hear each delivery. The retired one hears none. Two distinct errors belong to the first and last listeners.
 * @evidence contracts/testing.md#distinguishing-cases A normal edit and a gap leave the stream usable. A failure stops it and permits a fresh stream under the same path.
 * @evidence contracts/testing.md#execution-ownership An authored binding owns every callback. No native subscription or filesystem access is needed.
 */
export function test_fsevents_streams_finish_delivery_after_listener_failure(): void {
  const root = path.resolve("shared-stream");
  const file = path.join(root, "edit.ts");
  const binding = new FakeFseventsBinding();
  let fail!: (error: Error) => void;
  const streams = new FseventsStreams({
    watch: (location, listener, failure) => {
      fail = failure;
      return binding.watch(location, listener);
    },
  });
  const first = new Error("first");
  const last = new Error("last");
  const ended = new Error("ended");
  const heard: string[] = [];
  const names = ["first", "retired", "healthy", "last"];
  const watches: { close(): void }[] = names.map((name) => {
    const report = (event: string) => {
      heard.push(name + " " + event);
      if (name === "first") {
        watches[1]!.close();
        throw first;
      }
      if (name === "last") throw last;
    };
    const watch = streams.open(root, true, (event, entry, gap) =>
      report(gap ? "gap" : event + " " + entry),
    );
    watch.on("error", (error) => {
      assert.equal(error, ended);
      report("ended");
    });
    return watch;
  });
  const check = (deliver: () => void, event: string) => {
    assert.throws(deliver, (error: unknown) => {
      assert.deepEqual(
        heard.splice(0),
        ["first", "healthy", "last"].map((name) => name + " " + event),
        "shared stream skipped a live subscriber",
      );
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors.length, 2);
      assert.equal(error.errors[0], first);
      assert.equal(error.errors[1], last);
      return true;
    });
  };
  check(() => binding.emit(0, file, 0x1000), "change edit.ts");
  check(() => binding.emit(0, root, 0x1), "gap");
  const old = fail;
  check(() => old(ended), "ended");
  const next = streams.open(root, true, () => heard.push("next"));
  old(ended);
  binding.emit(0, root, 0x1);
  binding.emit(1, file, 0x1000);
  assert.deepEqual(heard, ["next"]);
  for (const watch of watches) watch.close();
  next.close();
  assert.deepEqual(
    binding.streams.map((stream) => stream.stops),
    [1, 1],
  );
}
