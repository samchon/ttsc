import assert from "node:assert/strict";
import path from "node:path";

import { openIsolatedRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openIsolatedRecursiveWatch";
import { WATCH_BROKER } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/WATCH_BROKER";
import { TestProject } from "../../../../utils/src/TestProject";
import { supplyWatchHelpers } from "../../internal/watch-broker/supplyWatchHelpers";

/**
 * Verifies an observer scope in the watch process asks for a recheck after each
 * notice that can hide a change, and is silent once it closed.
 *
 * An observer trusts the silence of its scope. A gap that is not passed on
 * leaves an edit unseen until the next one.
 *
 * 1. Open a scope, and assert its one request and its silence until an answer.
 * 2. Answer with events, readiness, a gap and an unnamed notice.
 * 3. Fail the scope twice, then close another one before its answer.
 * 4. Close the last scope, and assert the process ends with it.
 *
 * @evidence contracts/testing.md#behavioral-verification openIsolatedRecursiveWatch runs over a supplied process, and every request and notice is compared.
 * @evidence contracts/testing.md#independent-expectations The requests and answers are the protocol of `ttsc __watch`. A late readiness, a gap and an unnamed event can each hide a change.
 * @evidence contracts/testing.md#distinguishing-cases A named against an unnamed event, a first against a repeated failure, and two scopes of one process of which one closes early.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers this backend on every system. No process runs, and the helpers of this process are restored.
 */
export async function test_an_isolated_scope_rechecks_after_each_blind_notice(): Promise<void> {
  const helpers = supplyWatchHelpers();
  try {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-isolated-scope-"),
    );
    const { child, current, requests, say } = helpers.startBroker();
    const heard: [string, string | null][] = [];
    let errors = 0;
    const open = () =>
      openIsolatedRecursiveWatch(
        root,
        (type, file) => heard.push([type, file]),
        () => (errors += 1),
      );
    const scope = open();
    assert.deepEqual(requests(), [
      {
        allEvents: true,
        locations: [{ directory: root, recursive: true }],
        id: 1,
        op: "add",
      },
    ]);
    assert.equal(current.registrations.get(1)?.drains, false);
    await helpers.turn();
    assert.deepEqual(heard, [], "nothing is ready yet");

    const event = { directory: root, eventType: "change", id: 1 };
    say({ ...event, filename: "a.ts" });
    say({ ...event, filename: null });
    assert.deepEqual(heard.splice(0), [
      ["change", path.join(root, "a.ts")],
      ["change", null],
    ]);
    say({ id: 1, ready: true });
    await helpers.turn();
    say({ gap: true, id: 1 });
    say({ id: 1 });
    assert.deepEqual(heard.splice(0), [
      ["rename", null],
      ["rename", null],
      ["rename", null],
    ]);

    say({ failed: true, id: 1 });
    say({ failed: true, id: 1 });
    say({ gap: true, id: 1 });
    assert.equal(errors, 1, "a failure is told once");
    assert.deepEqual(heard, [], "a failed scope asks for no recheck");

    const second = open();
    requests();
    second.close();
    second.close();
    await helpers.turn();
    say({ ...event, filename: "a.ts", id: 2 });
    say({ failed: true, id: 2 });
    assert.deepEqual(heard, []);
    assert.equal(errors, 1);
    assert.deepEqual(requests(), [{ id: 2, op: "remove" }]);
    assert.equal(child.kills, 0, "another scope still needs the process");
    assert.equal(WATCH_BROKER.current, current);

    scope.close();
    assert.deepEqual(requests(), [{ id: 1, op: "remove" }]);
    assert.equal(child.stdin.writableEnded, true);
    assert.equal(child.kills, 1);
    assert.equal(WATCH_BROKER.current, undefined);
  } finally {
    helpers.dispose();
  }
}
