import assert from "node:assert/strict";
import path from "node:path";

import { RecursiveFsWatchBinding } from "../../../../../packages/ttsc/src/launcher/internal/watch/RecursiveFsWatchBinding";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { FakeRecursiveWatch } from "../../internal/FakeRecursiveWatch";

/**
 * Verifies a rebuild notice reaches every remaining tree (#3200).
 *
 * 1. Register three trees and end the second from the first callback.
 * 2. Throw from that callback and require delivery to the third tree.
 * 3. End the others and require the pending rebuild timer to be gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The recursive binding's own timer broadcasts to its snapshot of open trees.
 * @evidence contracts/testing.md#independent-expectations The first and third trees remain live. Only the first throws, so its exact failure must escape.
 * @evidence contracts/testing.md#distinguishing-cases Stopping on error loses the third tree. Calling every original callback also reaches the retired second tree.
 * @evidence contracts/testing.md#execution-ownership A fake native watch and the unit timer guard own all resources.
 */
export function test_recursive_fs_watch_binding_finishes_rebuild_notices(): void {
  const native = new FakeRecursiveWatch();
  const binding = new RecursiveFsWatchBinding(native.watch);
  const failure = new Error("listener");
  const heard: string[] = [];
  const stops: (() => void)[] = [];
  for (const name of ["one", "two", "three"])
    stops.push(
      binding.watch(
        path.resolve(name),
        () => {
          heard.push(name);
          if (name === "one") {
            stops[1]!();
            throw failure;
          }
        },
        assert.fail,
      ),
    );
  try {
    assert.throws(expireAllTimers, (error: unknown) => error === failure);
    assert.deepEqual(heard, ["one", "three"], "unfinished rebuild notice");
  } finally {
    for (const stop of stops) stop();
  }
  assert.deepEqual(expireAllTimers(), []);
}
