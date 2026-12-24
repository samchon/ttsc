import assert from "node:assert/strict";

import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies a change that reaches all modules costs one write, not one per
 * module, and is still answered module by module.
 *
 * A project with thousands of modules would otherwise have thousands of files
 * written for one edit of a global declaration.
 *
 * 1. Edit the declaration all modules read, with one host: assert that the
 *    project's signal alone moves, also on a retry, and that the modules' own
 *    move once the running build has served them.
 * 2. Edit it with two workers: assert that an answer from before the project's
 *    move ends no request of the other, and a later one does.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge and signal files run over a temporary project. Every assertion reads the files a host would watch.
 * @evidence contracts/testing.md#independent-expectations All modules read the declaration, so all must run, and the order of the case's deliveries states which of them are too old.
 * @evidence contracts/testing.md#distinguishing-cases One host and two, a change between builds and during one, and answers from before and after the move.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers; no process, bundler or native watch opens.
 */
export async function test_watch_bridge_moves_one_signal_for_a_change_every_module_reads(): Promise<void> {
  // 1. One host.
  const project = createSignalProject();
  const host = openSignalHost(project, { modules: true, passes: true });
  try {
    host.build(...project.modules);
    project.moved();
    assert.deepEqual(host.hear("global.d.ts"), ["project"]);
    assert.deepEqual(host.advance(50), ["project"], "nor does a retry");
    host.build(...project.modules);
    assert.deepEqual(host.overdue(), []);

    // A module this build has still to run needs no second run.
    host.begin();
    for (const name of project.modules) host.deliver(name);
    assert.deepEqual(host.hear("global.d.ts"), [...project.modules]);
  } finally {
    await host.bridge.close();
  }

  // 2. Two workers.
  const shared = createSignalProject();
  const one = openSignalHost(shared, { modules: true, pooled: true });
  const other = openSignalHost(shared, { modules: true, pooled: true });
  try {
    one.begin();
    one.deliver("a.ts");
    other.begin();
    other.deliver("b.ts");
    shared.moved();
    assert.deepEqual(one.hear("global.d.ts"), ["project"]);
    other.bridge.changed(shared.source("global.d.ts"));
    assert.deepEqual(shared.moved(), ["project"]);
    one.begin();
    shared.state(shared.compile().inputs);
    one.deliver("a.ts");
    assert.deepEqual(other.advance(50), ["b.ts"], "its answer is older");
    one.deliver("b.ts");
    assert.deepEqual(other.overdue(), []);
  } finally {
    for (const worker of [one, other]) await worker.bridge.close();
  }
}
