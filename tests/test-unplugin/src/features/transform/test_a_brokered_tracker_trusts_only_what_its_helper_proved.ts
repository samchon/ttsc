import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { registerBrokeredMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/registerBrokeredMutationTracker";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyWatchHelpers } from "../../internal/watch-broker/supplyWatchHelpers";

/**
 * Verifies a tracker in the watch process keeps the host alive while it waits,
 * records events by the caller's names, and trusts only a proven silence.
 *
 * A generation is served without a read while its tracker vouches for it. A
 * lost answer that counted as silence would serve an old result.
 *
 * 1. Register two directories, one without a physical name, and answer.
 * 2. Send an event and a gap, then drain with and without an unproven directory.
 * 3. Lose the process during a drain, and refuse to start another one.
 *
 * @evidence contracts/testing.md#behavioral-verification registerBrokeredMutationTracker runs over a supplied process, and its requests, its records and its hold on the host are compared.
 * @evidence contracts/testing.md#independent-expectations The requests and answers are the protocol of `ttsc __watch`. The helper answers by physical names, which the test chose apart from the caller's.
 * @evidence contracts/testing.md#distinguishing-cases A resolved against an unresolved name, a partial against a full proof, a closed against a lost tracker, and a process that never started.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers this backend on every system. No process runs, and the helpers of this process are restored.
 */
export async function test_a_brokered_tracker_trusts_only_what_its_helper_proved(): Promise<void> {
  const createTracker = (): TtscProjectMutationTracker => ({
    changes: new Set(),
    changesOmitted: false,
    close: () => undefined,
    failed: false,
    membershipChanged: false,
  });
  const helpers = supplyWatchHelpers();
  try {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-brokered-tracker-"),
    );
    TestProject.writeFiles(root, { "src/a.ts": "", "types/b.d.ts": "" });
    const src = path.join(root, "src");
    const types = path.join(root, "types");
    const { child, references, requests, say } = helpers.startBroker();
    const tracker = createTracker();
    let opened = false;
    const opening = registerBrokeredMutationTracker(
      tracker,
      [
        { directory: src, recursive: true },
        { directory: types, names: ["b.d.ts"] },
      ],
      false,
      {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        realpath: (location) => {
          // The helper reports the physical name, or the caller's own when the
          // directory has none to resolve.
          if (location === types) throw new Error("ENOENT");
          return path.join(location, "physical");
        },
      },
      { filters: { classify: (_directory, _file, type) => type as "change" } },
    ).then(() => (opened = true));
    assert.deepEqual(requests(), [
      {
        allEvents: false,
        locations: [
          { directory: path.join(src, "physical"), recursive: true },
          { directory: types, names: ["b.d.ts"] },
        ],
        id: 1,
        op: "add",
      },
    ]);
    await helpers.turn();
    assert.equal(opened, false, "it waits for the helper's answer");
    assert.deepEqual(references, [true], "a wait keeps the host alive");
    say({ id: 1, ready: true });
    await opening;
    assert.deepEqual(references, [true, false]);

    say({
      directory: path.join(src, "physical"),
      eventType: "change",
      filename: "a.ts",
      id: 1,
    });
    assert.deepEqual([...tracker.changes], [path.join(src, "a.ts")]);
    assert.equal(tracker.membershipChanged, false);
    say({ gap: true, id: 1 });
    assert.equal(tracker.unverified, true);

    // The drain is the helper's: its verdict names what it could not prove.
    const drained = tracker.drain!();
    assert.deepEqual(requests(), [{ id: 2, op: "drain" }]);
    assert.deepEqual(references, [true, false, true]);
    say({
      drained: true,
      id: 2,
      unproven: [{ directory: path.join(src, "physical"), id: 1 }],
    });
    assert.equal(await drained, true);
    assert.deepEqual([...(tracker.unproven ?? [])], [src]);
    assert.deepEqual(references, [true, false, true, false]);
    const proven = tracker.drain!();
    say({ drained: true, id: 3 });
    assert.equal(await proven, true);
    assert.equal(tracker.unproven, undefined);

    // A wait that ends beside an unanswered drain keeps the host alive for it.
    const unanswered = tracker.drain!();
    const beside = createTracker();
    const besideOpened = registerBrokeredMutationTracker(
      beside,
      [{ directory: types }],
      true,
      DEFAULT_FILESYSTEM_OPERATIONS,
    );
    say({ id: 5, ready: true });
    await besideOpened;
    assert.equal(references.at(-1), true);
    tracker.close();
    assert.equal(tracker.failed, true);
    assert.equal(beside.failed, false);
    assert.equal(child.kills, 0);
    child.emit("exit", 1, null);
    assert.equal(await unanswered, false, "a lost helper proves nothing");
    assert.equal(references.at(-1), false);
    assert.equal(beside.failed, true);

    // A system can refuse to start the helper, as macOS does with `EBADF` in a
    // process full of descriptors. The generation then goes on without a watch.
    const unstarted = createTracker();
    await registerBrokeredMutationTracker(
      unstarted,
      [{ directory: root, recursive: true }],
      false,
      DEFAULT_FILESYSTEM_OPERATIONS,
      {
        open: () =>
          helpers.openBroker(() => {
            throw Object.assign(new Error("spawn EBADF"), { code: "EBADF" });
          }) as never,
      },
    );
    assert.equal(unstarted.failed, true, "a helper that did not start");
    assert.equal(unstarted.drain, undefined);
    assert.equal(WATCH_BROKER.current, undefined);
  } finally {
    helpers.dispose();
  }
}
