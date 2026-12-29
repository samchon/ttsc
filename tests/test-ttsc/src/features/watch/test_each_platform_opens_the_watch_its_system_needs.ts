import assert from "node:assert/strict";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { createFilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/createFilesystemWatch";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch of a thread takes the form that its system needs.
 *
 * Only Linux drops events without a notice that Node passes on, so its watches
 * count together. Only Windows tells nothing of a directory that left, so its
 * watches end with the directory. Every other system gets its own watch as it
 * is.
 *
 * 1. Take the watch of macOS and FreeBSD: it is the native one itself.
 * 2. Take the watch of Linux with a queue of eight events, open two and fill half
 *    of it with two events of each: both are told of a loss.
 * 3. Take the watch of Windows and open one: the directory above it is watched
 *    too, and the same events tell of no loss.
 *
 * @evidence contracts/testing.md#behavioral-verification The real factory builds each platform's watch over recorded native watches.
 * @evidence contracts/testing.md#independent-expectations Which system hides a loss and which one hides a removal is stated above, and four events are half of the queue.
 * @evidence contracts/testing.md#distinguishing-cases Neither Linux watch reaches the bound alone, so one gauge for each watch fails. The same events on Windows tell no loss.
 * @evidence contracts/testing.md#execution-ownership The unit owns one temporary directory and the recorded watches. No native watch opens, so it runs on every platform.
 */
export function test_each_platform_opens_the_watch_its_system_needs(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-platform-watch-"),
  );
  /** Open these places on a platform, and send each of them two events. */
  const burst = (platform: NodeJS.Platform, locations: readonly string[]) => {
    const { openFileWatch, watchers } = recordWatchers(
      watchDirectoryThroughFsWatch,
    );
    const watch = createFilesystemWatch(
      platform,
      openFileWatch as FilesystemWatch,
      8,
    );
    const lost: string[] = [];
    for (const location of locations)
      watch(location, { persistent: true }, (_event, filename) => {
        if (filename === null) lost.push(location);
      });
    for (const { listener, location } of [...watchers])
      if (locations.includes(location))
        for (let event = 0; event < 2; ++event) listener("change", "entry");
    return { lost, watched: watchers.map(({ location }) => location) };
  };

  const native = (() => undefined) as unknown as FilesystemWatch;
  for (const platform of ["darwin", "freebsd"] as const)
    ledger.row(platform, () =>
      assert.equal(createFilesystemWatch(platform, native, 8), native),
    );
  ledger.row("linux", () => {
    const places = ["one", "two"].map((name) => `${root}-${name}`);
    assert.deepEqual(burst("linux", places), { lost: places, watched: places });
  });
  ledger.row("win32", () => {
    const { lost, watched } = burst("win32", [root]);
    assert.deepEqual(lost, []);
    assert.equal(watched.length, 2, "the directory and the one above it");
    assert.ok(watched.includes(root));
  });
  ledger.throwIfFailed("a platform got the watch of another one");
}
