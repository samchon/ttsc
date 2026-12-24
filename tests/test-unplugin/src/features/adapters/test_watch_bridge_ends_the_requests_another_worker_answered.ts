import assert from "node:assert/strict";

import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies one worker's delivery ends the requests of another worker of the
 * same pool, and only an answer to the change itself does.
 *
 * Pooled workers hold the same modules and share their signals, but not their
 * memory. A worker that waited for a delivery of its own would run a finished
 * module again and again.
 *
 * 1. Tell both workers of a change and deliver its reader in one: assert that the
 *    other asks for nothing, and that an older delivery does not end a newer
 *    request.
 * 2. Tell one of a change to an input nothing reads: assert that a record that
 *    states the input ends the request, and one that states an older state does
 *    not.
 *
 * @evidence contracts/testing.md#behavioral-verification Two real bridges share one project's record and signals, as two processes do.
 * @evidence contracts/testing.md#independent-expectations Whether an answer is newer than a change follows from the order in which the case edits, records and delivers.
 * @evidence contracts/testing.md#distinguishing-cases A delivery and a record, each before and after the change it should answer. A change every module reads is the case of `test_watch_bridge_moves_one_signal_for_a_change_every_module_reads`.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers; no worker process starts.
 */
export async function test_watch_bridge_ends_the_requests_another_worker_answered(): Promise<void> {
  const project = createSignalProject();
  const one = openSignalHost(project, { modules: true, pooled: true });
  const other = openSignalHost(project, { modules: true, pooled: true });
  try {
    for (const worker of [one, other]) {
      worker.begin();
      worker.deliver("b.ts");
    }
    project.moved();

    // 1. A change that both workers hear of.
    assert.deepEqual(one.hear("types.d.ts"), ["b.ts"]);
    other.bridge.changed(project.source("types.d.ts"));
    assert.deepEqual(project.moved(), ["b.ts"]);
    one.begin();
    project.state(project.compile().inputs);
    one.deliver("b.ts");
    assert.deepEqual(other.overdue(), [], "one delivery answers both");
    assert.deepEqual(one.hear("types.d.ts"), ["b.ts"]);
    assert.deepEqual(one.advance(50), ["b.ts"], "an older one does not");

    // 2. One compile of any worker shows what an unread input reaches now.
    assert.deepEqual(other.hear("loose.d.ts"), []);
    project.state(project.compile().inputs);
    assert.deepEqual(other.overdue(), [], "the record states the input");
    assert.deepEqual(other.hear("loose.d.ts"), []);
    assert.deepEqual(other.advance(1_000), ["b.ts"], "it states an older one");
  } finally {
    for (const worker of [one, other]) await worker.bridge.close();
  }
}
