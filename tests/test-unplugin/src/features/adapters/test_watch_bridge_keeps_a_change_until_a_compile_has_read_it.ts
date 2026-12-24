import assert from "node:assert/strict";
import fs from "node:fs";

import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies a change waits until a compile has read it, whichever module was
 * asked for that compile and whatever the change reaches afterwards
 * (samchon/ttsc#2841).
 *
 * The bridge asks one module for a compile. If that module left the build, the
 * change was forgotten, and what it newly reaches never ran.
 *
 * 1. Let a change reach restored modules only by the new graph: assert that they
 *    run after the compile that shows it.
 * 2. Let the module that is to compile a change leave the build, then all of them:
 *    assert which signals move in its place, with and without another compiler
 *    of the process.
 * 3. Deliver a module for the first time after the change it reads, then delete
 *    both: assert that it owes a run, and that nothing is due afterwards.
 * 4. Let a host never report a build: assert that it is asked for one more module
 *    each time, until one compile answers all.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge and signal files run over a temporary project. Every assertion reads the files a host would watch.
 * @evidence contracts/testing.md#independent-expectations Each expected list is written from the import relations of the project and from which modules the host still builds.
 * @evidence contracts/testing.md#distinguishing-cases A module that is present, dropped, restored, delivered late or deleted, and a host that reports its builds or does not.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers; no process, bundler or native watch opens.
 */
export async function test_watch_bridge_keeps_a_change_until_a_compile_has_read_it(): Promise<void> {
  const project = createSignalProject();
  const last = openSignalHost(project, { modules: true, passes: true });
  last.build(...project.modules);
  await last.bridge.close();
  const host = openSignalHost(project, { modules: true, passes: true });
  try {
    // 1. The host restored `b` and `c`. Only the new graph reaches them.
    host.build("a.ts");
    project.moved();
    project.readByAll("loose.d.ts");
    assert.deepEqual(host.hear("loose.d.ts"), []);
    assert.deepEqual(host.advance(1_000), ["a.ts"]);
    host.build("a.ts");
    assert.deepEqual(project.moved(), ["b.ts", "c.ts"]);
    host.build(...project.modules);
    assert.deepEqual(host.overdue(), []);

    // 2. The module that was to compile the change leaves the build.
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    host.begin();
    host.bridge.compiled((file) => file !== project.watched.get("b.ts"));
    project.moved();
    assert.deepEqual(host.advance(50), ["a.ts"]);
    host.build("a.ts", "c.ts");
    assert.deepEqual(host.overdue(), []);

    // So do all, while the host's cache still holds them.
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"], "from the cache");
    host.begin();
    host.bridge.compiled(() => false);
    assert.deepEqual(project.moved(), ["project"]);
    assert.deepEqual(host.overdue(), [], "no watcher observes it");

    // Unless another compiler of the process has a module to ask.
    const beside = openSignalHost(project, { modules: true, passes: true });
    try {
      beside.build("a.ts");
      host.bridge.changed(project.edit("types.d.ts"));
      assert.deepEqual(project.moved(), ["b.ts"]);
    } finally {
      await beside.bridge.close();
    }
  } finally {
    await host.bridge.close();
  }

  // 3. A module that the running build reaches first after the change was heard.
  const fresh = createSignalProject();
  const late = openSignalHost(fresh, { modules: true, passes: true });
  try {
    late.begin();
    late.deliver("a.ts");
    assert.deepEqual(late.hear("types.d.ts"), [], "b is not known yet");
    assert.equal(
      late.deliver("b.ts"),
      undefined,
      "delivered before the change",
    );
    late.build(...fresh.modules);
    fresh.moved();

    // The declaration vanishes with its only reader, so no compile is due.
    assert.deepEqual(late.hear("types.d.ts"), ["b.ts"]);
    for (const name of ["types.d.ts", "b.ts"])
      fs.unlinkSync(fresh.source(name));
    late.bridge.changed(fresh.source("types.d.ts"));
    assert.deepEqual(fresh.moved(), []);
    assert.deepEqual(late.overdue(), []);
  } finally {
    await late.bridge.close();
  }

  // 4. A host that reports no build.
  const quiet = createSignalProject();
  const silent = openSignalHost(quiet, { modules: true });
  try {
    silent.begin();
    for (const name of quiet.modules) silent.deliver(name);
    silent.advance(0);
    assert.deepEqual(silent.hear("loose.d.ts"), []);
    assert.deepEqual(silent.advance(1_000), ["a.ts"]);
    assert.deepEqual(silent.advance(4_000), ["a.ts", "b.ts"]);
    silent.begin();
    silent.deliver("b.ts");
    assert.deepEqual(silent.overdue(), [], "one compile answers all");
  } finally {
    await silent.bridge.close();
  }
}
