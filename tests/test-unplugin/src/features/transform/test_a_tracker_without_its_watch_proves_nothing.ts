import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { settleOpenedDirectoryWatches } from "../../../../../packages/unplugin/src/core/transform/tracker/settleOpenedDirectoryWatches";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyWatchHelpers } from "../../internal/watch-broker/supplyWatchHelpers";

/**
 * Verifies both trackers fail as soon as their watch is refused, broken,
 * closed, lost or never answered.
 *
 * A failed tracker sends the delivery to the full proof. One that still counted
 * as listening would turn its silence into a proof of unchanged files.
 *
 * 1. Open each tracker over a supplied watch, then break, close and refuse it.
 * 2. Open each over the running system's own backend, and lose the process.
 * 3. Settle openings that answer, refuse and stay silent.
 *
 * @evidence contracts/testing.md#behavioral-verification Both tracker constructors and settleOpenedDirectoryWatches run over supplied watches and processes.
 * @evidence contracts/testing.md#independent-expectations A watch that does not listen has nothing to say about a change. The changed paths and their relation to the input are literals.
 * @evidence contracts/testing.md#distinguishing-cases The project against the host inputs, five ways to lose a watch against a working one, and a path that holds the input against its neighbor.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. No process and no native watch runs, the silent opening waits one millisecond, and the helpers of this process are restored.
 */
export async function test_a_tracker_without_its_watch_proves_nothing(): Promise<void> {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-trackers-"));
  TestProject.writeFiles(root, { "src/a.ts": "", "src/b.ts": "" });
  const input = path.join(root, "src", "a.ts");
  for (const [name, create] of [
    [
      "host inputs",
      (filesystem: TtscTransformFilesystemOperations) =>
        createHostInputMutationTracker([input], filesystem, new Set([input])),
    ],
    [
      "project",
      (filesystem: TtscTransformFilesystemOperations) =>
        createProjectMutationTracker(
          [{ path: root, relevant: true, signature: "" }],
          new Set([input]),
          filesystem,
        ),
    ],
  ] as const) {
    let broken: () => void = assert.fail;
    let closed = 0;
    const supplied: TtscTransformFilesystemOperations = {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      watch: (_directory, _listener, onError) => {
        broken = onError;
        return { close: () => (closed += 1) };
      },
    };
    await ledger.rowAsync(`${name}: a broken watch`, async () => {
      closed = 0;
      const tracker = await create(supplied);
      assert.equal(tracker.failed, false, "it listens at first");
      assert.equal(tracker.contentAuthoritative, false);
      assert.equal(tracker.drain, undefined, "no helper to ask");
      for (const [changed, overlaps] of [
        [input, true],
        [path.dirname(input), true],
        [path.join(root, "src", "b.ts"), false],
      ] as const)
        assert.equal(tracker.overlaps!(input, changed), overlaps, changed);
      broken();
      assert.equal(tracker.failed, true);
      tracker.close();
      tracker.close();
      assert.equal(closed, 1, "closed once");
    });
    await ledger.rowAsync(`${name}: a closed watch`, async () => {
      const tracker = await create(supplied);
      tracker.close();
      assert.equal(tracker.failed, true);
    });
    await ledger.rowAsync(`${name}: a refused watch`, async () => {
      const tracker = await create({
        ...supplied,
        watch: () => {
          throw new Error("EMFILE");
        },
      });
      assert.equal(tracker.failed, true);
    });
    await ledger.rowAsync(`${name}: a lost process`, async () => {
      const helpers = supplyWatchHelpers();
      try {
        const broker = helpers.startBroker();
        const helper = helpers.startLinuxHelper();
        const opening = create(DEFAULT_FILESYSTEM_OPERATIONS);
        const brokered =
          process.platform === "win32" || process.platform === "darwin";
        assert.deepEqual(
          [broker.requests().length, helper.requests().length],
          brokered ? [1, 0] : [0, 1],
          "each system asks its own helper",
        );
        // Node destroys the request pipe of a process that ended.
        const { child } = brokered ? broker : helper;
        child.stdin.destroy();
        child.emit("exit", 1, null);
        const tracker = await opening;
        assert.equal(tracker.failed, true);
        assert.equal(await tracker.drain!(), false, "nothing to drain");
        tracker.close();
      } finally {
        helpers.dispose();
      }
    });
  }
  for (const [name, ready, failed] of [
    ["an answered opening", Promise.resolve(true), false],
    ["a refused opening", Promise.resolve(false), true],
    ["a silent opening", new Promise<boolean>(() => undefined), true],
    ["an opening that needs no answer", undefined, false],
  ] as [string, Promise<boolean> | undefined, boolean][])
    await ledger.rowAsync(name, async () => {
      const tracker: TtscProjectMutationTracker = {
        changes: new Set(),
        changesOmitted: false,
        close: () => undefined,
        failed: false,
        membershipChanged: false,
      };
      await settleOpenedDirectoryWatches(
        tracker,
        [
          { ready: Promise.resolve(true) },
          ready === undefined ? {} : { ready },
        ],
        DEFAULT_FILESYSTEM_OPERATIONS,
        name === "a silent opening" ? 1 : undefined,
      );
      assert.equal(tracker.failed, failed);
    });
  ledger.throwIfFailed("a tracker without its watch");
}
