import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies a host that asks before it serves a cached module gets one signal
 * for its build and a refusal for the reached modules alone
 * (samchon/ttsc#2669).
 *
 * Such a host watches one file for the whole project. If every module were
 * refused after it moved, one edit would still run all of them.
 *
 * 1. Edit a declaration and an imported module: assert that the project's signal
 *    starts the build, and which modules are refused before and after their
 *    delivery.
 * 2. Edit while a build runs, before and after it served the reader: assert that
 *    only the second asks for another build.
 * 3. Edit an input nothing reads, and let the host drop each module that is asked
 *    for: assert that the next one takes over, and that a dropped module is
 *    refused when it returns.
 * 4. Fail a build, delete the signals, and let the last module leave: assert that
 *    a failure is not repeated and that one more build answers the rest.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge and its signal file run over a temporary project, and every refusal is the bridge's own answer.
 * @evidence contracts/testing.md#independent-expectations Each refusal follows from the import relations of the project and from which modules the host was served since the change.
 * @evidence contracts/testing.md#distinguishing-cases A reached, an unread and an own module, changes before and after the module was served, dropped modules, a failed build and a cleaned folder. A host with a signal per module is the case of `test_watch_bridge_runs_only_the_modules_a_change_reaches`.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers; no process, bundler or native watch opens.
 */
export async function test_watch_bridge_refuses_only_the_reached_modules_to_a_host_that_asks(): Promise<void> {
  const project = createSignalProject();
  const host = openSignalHost(project, { passes: true });
  type Module = (typeof project.modules)[number];
  try {
    const states = host.build(...project.modules);
    const ask = (name: Module): boolean => host.owes(name, states.get(name));
    const settle = (name: Module): void => {
      states.set(name, host.deliver(name));
    };
    assert.deepEqual(
      [...project.watched.values()].filter((file) => fs.existsSync(file)),
      [project.watched.get("project")],
      "no file is made that no host watches",
    );
    assert.deepEqual(project.moved(), []);

    // 1. A declaration, which the host does not watch.
    assert.deepEqual(host.hear("types.d.ts"), ["project"]);
    assert.deepEqual(project.modules.map(ask), [false, true, false]);
    assert.deepEqual(host.advance(50), ["project"]);
    host.begin();
    settle("b.ts");
    host.bridge.compiled();
    assert.deepEqual(project.modules.map(ask), [false, false, false]);
    assert.deepEqual(host.overdue(), []);

    // The host builds for a module of its own, and asks about the importer.
    assert.deepEqual(host.hear("a.ts"), []);
    host.begin();
    assert.equal(ask("c.ts"), true);
    settle("a.ts");
    settle("c.ts");
    host.bridge.compiled();
    assert.deepEqual(host.overdue(), []);

    // 2. A build that has yet to reach the module needs no second one.
    host.begin();
    assert.deepEqual(host.hear("types.d.ts"), []);
    host.compile();
    settle("b.ts");
    host.bridge.compiled();
    assert.deepEqual(host.overdue(), []);

    // 3. The module that shows what an unread input reaches is as current as the
    // others until it is asked, and another takes over if the host dropped it.
    assert.deepEqual(host.hear("loose.d.ts"), []);
    host.begin();
    assert.deepEqual(project.modules.map(ask), [false, false, false]);
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);
    assert.deepEqual(project.modules.map(ask), [true, false, false]);
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);
    assert.deepEqual(project.modules.map(ask), [true, true, false]);
    host.begin();
    settle("b.ts");
    host.bridge.compiled();
    assert.deepEqual(host.overdue(), []);

    // A build that served the module already needs one.
    host.begin();
    assert.equal(ask("b.ts"), false);
    assert.deepEqual(host.hear("types.d.ts"), ["project"]);
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);

    // 4. A failed build is not repeated, and its modules stay refused.
    host.begin();
    host.bridge.compiled(undefined, false);
    assert.deepEqual(host.overdue(), []);
    assert.equal(ask("b.ts"), true);

    // A host that dropped the reached module compiled nothing, so another one
    // shows what the change reaches now.
    assert.equal(host.bridge.owes(project.record), true);
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);
    assert.equal(ask("c.ts"), true);
    host.begin();
    settle("c.ts");
    host.bridge.compiled();
    assert.equal(host.bridge.owes(project.record), false);
    assert.deepEqual(host.overdue(), []);
    assert.equal(ask("b.ts"), true, "it runs when it returns");
    fs.rmSync(path.dirname(project.record), { recursive: true });
    assert.deepEqual(host.hear("a.ts"), ["project"], "after a clean");

    // It drops the last module too, and what its cache holds is asked at once.
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(project.moved(), ["project"]);
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(host.overdue(), [], "a build answers it");
  } finally {
    await host.bridge.close();
  }
}
