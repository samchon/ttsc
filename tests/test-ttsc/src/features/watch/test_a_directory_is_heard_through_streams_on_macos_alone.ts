import assert from "node:assert/strict";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { watchDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectory";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a directory is heard through the streams of macOS there, and through
 * Node's watch on every other system.
 *
 * On macOS all watches of Node share one stream of the process, and ttsc keeps
 * its own streams apart from it. No other system has them.
 *
 * 1. Open a directory on macOS: the streams are asked, with the directory, its
 *    depth and the listener, and Node's watch is not.
 * 2. Open one on Linux and on Windows: Node's watch is asked, and no stream is.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function opens each directory, and the case records which supplied operation it asks and with what.
 * @evidence contracts/testing.md#independent-expectations Which system has streams is stated above, and every argument is written by the case.
 * @evidence contracts/testing.md#distinguishing-cases Both operations are supplied on every platform, so asking the wrong one, or both, fails.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with supplied operations; no native watch or stream opens.
 */
export function test_a_directory_is_heard_through_streams_on_macos_alone(): void {
  const ledger = new TestFailureLedger();
  for (const [platform, opened] of [
    ["darwin", "streams"],
    ["linux", "watch"],
    ["win32", "watch"],
  ] as const)
    ledger.row(platform, () => {
      const asked: unknown[] = [];
      const handle = { close() {}, on() {} };
      const listener = () => {};
      const actual = watchDirectory("owned-directory", true, listener, {
        platform,
        streams: () => ({
          open: (...request) => {
            asked.push("streams", ...request);
            return handle;
          },
        }),
        watch: ((location: string, options: unknown) => {
          asked.push("watch", location, options);
          return handle;
        }) as unknown as FilesystemWatch,
      });
      assert.equal(actual, handle);
      assert.deepEqual(
        asked,
        opened === "streams"
          ? ["streams", "owned-directory", true, listener]
          : ["watch", "owned-directory", { persistent: true, recursive: true }],
      );
    });
  ledger.throwIfFailed("a directory is heard through the wrong operation");
}
