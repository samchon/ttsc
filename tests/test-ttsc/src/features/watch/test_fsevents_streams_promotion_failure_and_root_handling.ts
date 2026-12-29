import assert from "node:assert/strict";
import path from "node:path";

import { FseventsStreams } from "../../../../../packages/ttsc/src/launcher/internal/watch/FseventsStreams";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies `FseventsStreams` ancestor sharing, promotion with deferred handoff
 * gaps, directory-move fan-out, stream failure propagation, and silent root
 * handling.
 *
 * 1. Opening a child watch and then its parent promotes the stream once, stops the
 *    displaced child stream, and delivers a deferred handoff gap notification
 *    to the transferred child watch.
 * 2. Opening a second watch beneath an already-open ancestor reuses the ancestor
 *    stream (zero extra native watches).
 * 3. A `MOVED | DIRECTORY` event on a parent directory notifies sub-watches by
 *    their own basenames, and an out-of-root event or gap flag triggers `gap:
 *    true`.
 * 4. Stream failure unregisters the stream, stops it, and emits `error` on every
 *    active subscriber.
 * 5. A non-recursive watch on the filesystem root opens zero native streams.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `FseventsStreams` directly through an injected binding that records opened/stopped streams and injects FSEvents flags and stream failures.
 * @evidence contracts/testing.md#independent-expectations Exact stream open/stop counts, event names, gap flags, and error deliveries are independently asserted.
 * @evidence contracts/testing.md#distinguishing-cases Ancestor reuse vs promotion, in-root edit vs directory move vs out-of-root gap, active vs closed watch on stream failure, and non-recursive disk root vs nested directory contrast directly.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit with an injected fake binding; opens no real FSEventStream or disk handle.
 */
export async function test_fsevents_streams_promotion_failure_and_root_handling(): Promise<void> {
  const ledger = new TestFailureLedger();

  const root = path.resolve("/ttsc-fsevents-fixture");
  const child = path.join(root, "packages", "app");
  const sibling = path.join(root, "packages", "lib");

  const createHarness = () => {
    const opened: Array<{
      root: string;
      stopped: number;
      emit: (file: string, flags: number) => void;
      fail: (error: Error) => void;
    }> = [];
    const streams = new FseventsStreams({
      watch(watchRoot, handler, onFailure) {
        const entry = {
          root: watchRoot,
          stopped: 0,
          emit: handler,
          fail: onFailure,
        };
        opened.push(entry);
        return () => {
          entry.stopped += 1;
        };
      },
    });
    return { opened, streams };
  };

  await ledger.rowAsync(
    "ancestor promotion transfers watches, stops displaced stream and emits gap",
    async () => {
      const { opened, streams } = createHarness();
      const childEvents: Array<[string, string | null, boolean | undefined]> =
        [];
      const parentEvents: Array<[string, string | null, boolean | undefined]> =
        [];

      const wChild = streams.open(child, false, (ev, name, gap) =>
        childEvents.push([ev, name, gap]),
      );
      assert.equal(opened.length, 1);
      assert.equal(opened[0]!.root, child);

      // Promote by opening ancestor root.
      const wParent = streams.open(root, true, (ev, name, gap) =>
        parentEvents.push([ev, name, gap]),
      );
      assert.equal(opened.length, 2);
      assert.equal(opened[0]!.stopped, 1, "displaced child stream stopped");
      assert.equal(opened[1]!.root, root);

      // Drain microtask for deferred handoff gap.
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      assert.deepEqual(childEvents, [["rename", null, true]]);
      assert.deepEqual(parentEvents, []);

      // Sibling under open ancestor reuses existing stream (work-count guard: 0 new opens).
      const siblingEvents: Array<[string, string | null, boolean | undefined]> =
        [];
      const wSibling = streams.open(sibling, false, (ev, name, gap) =>
        siblingEvents.push([ev, name, gap]),
      );
      assert.equal(opened.length, 2, "sibling reuses ancestor stream");

      // Modified file in child notifies both direct child and recursive parent.
      childEvents.length = 0;
      opened[1]!.emit(path.join(child, "index.ts"), 0x1000);
      assert.deepEqual(childEvents, [["change", "index.ts", undefined]]);
      assert.deepEqual(parentEvents, [
        [
          "change",
          path.relative(root, path.join(child, "index.ts")),
          undefined,
        ],
      ]);
      assert.deepEqual(siblingEvents, []);

      // Directory move on packages notifies sub-watches by their own basenames.
      childEvents.length = 0;
      siblingEvents.length = 0;
      opened[1]!.emit(path.join(root, "packages"), 0x200 | 0x20000);
      assert.ok(
        childEvents.some(([, name]) => name === "app"),
        "child watch hears moved ancestor via own basename",
      );
      assert.ok(
        siblingEvents.some(([, name]) => name === "lib"),
        "sibling watch hears moved ancestor via own basename",
      );

      // Out-of-root event triggers gap on active subscribers.
      childEvents.length = 0;
      opened[1]!.emit(path.resolve("/unrelated-outside-root/file.ts"), 0x1000);
      assert.deepEqual(childEvents, [["rename", null, true]]);

      wChild.close();
      wSibling.close();
      assert.equal(opened[1]!.stopped, 0, "parent watch keeps stream alive");
      wParent.close();
      assert.equal(opened[1]!.stopped, 1, "last close stops stream");
      // Idempotent second close.
      wParent.close();
      assert.equal(opened[1]!.stopped, 1);
    },
  );

  ledger.row(
    "stream failure unregisters stream and notifies active watches only",
    () => {
      const { opened, streams } = createHarness();
      const errsA: Error[] = [];
      const errsB: Error[] = [];
      const wA = streams.open(child, false, () => undefined);
      const wB = streams.open(child, false, () => undefined);
      wA.on("error", (err) => errsA.push(err));
      wB.on("error", (err) => errsB.push(err));
      wB.close();

      const boom = new Error("fsevents died");
      opened[0]!.fail(boom);
      assert.deepEqual(errsA, [boom]);
      assert.deepEqual(errsB, []);
      assert.equal(opened[0]!.stopped, 1);

      // Opening after failure starts a fresh stream.
      const wC = streams.open(child, false, () => undefined);
      assert.equal(opened.length, 2);
      wA.close();
      wC.close();
    },
  );

  ledger.row("non-recursive disk root watch opens zero native streams", () => {
    const { opened, streams } = createHarness();
    const diskRoot = path.parse(root).root;
    const wRoot = streams.open(diskRoot, false, () => undefined);
    assert.equal(opened.length, 0);
    wRoot.close();
  });

  ledger.throwIfFailed("FseventsStreams verification failed");
}
