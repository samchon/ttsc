import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies a change reaches the modules a host restored from its own cache,
 * which no delivery of this session ever named.
 *
 * The bridge knows a module from its delivery. A restored one has none, so an
 * edit of what it read would leave it as the last session built it.
 *
 * 1. Restore a session: assert that its first change runs the whole project once
 *    and later ones the modules they reach, and that the signal of a vanished
 *    module goes with it.
 * 2. Let two compilers share a generation: assert that only the first tells a
 *    restored module.
 * 3. Take the module paths out of the signals: assert that a change still finds its
 *    reader, so none of them was opened (samchon/ttsc#2831).
 *
 * @evidence contracts/testing.md#behavioral-verification A real bridge writes the signals of the last session and another one takes them over. Every assertion reads the files a host would watch.
 * @evidence contracts/testing.md#independent-expectations Each expected list is written from the import relations of the project and from which modules the new session delivered.
 * @evidence contracts/testing.md#distinguishing-cases A first and a later change, a delivered, a restored and a deleted module, one compiler and two, and signals with and without their text.
 * @evidence contracts/testing.md#execution-ownership One in-process unit with scripted timers; no process, bundler or native watch opens.
 */
export async function test_watch_bridge_reaches_the_modules_a_host_restored(): Promise<void> {
  /** A project whose last session delivered every module. */
  const restore = async () => {
    const project = createSignalProject();
    const last = openSignalHost(project, { modules: true, passes: true });
    last.build(...project.modules);
    await last.bridge.close();
    return project;
  };

  // 1. One restored session.
  const project = await restore();
  const host = openSignalHost(project, { modules: true, passes: true });
  try {
    // A build start hands the bridge the record, and no module runs.
    host.bridge.register(project.record, project.compile().inputs);
    project.moved();
    assert.deepEqual(host.hear("types.d.ts"), ["project"]);
    host.build("a.ts");
    assert.deepEqual(project.moved(), [], "every module runs already");

    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    assert.deepEqual(host.advance(1_000), ["a.ts"], "another host may hold b");
    host.build("a.ts");
    assert.deepEqual(project.moved(), [], "b was told of this change");

    // The signal of a module that no longer exists goes with it.
    fs.unlinkSync(project.source("c.ts"));
    const known = new Map<string, string | undefined>();
    projectSignals.list(project.record, known);
    assert.deepEqual(
      new Set(known.values()),
      new Set([project.source("a.ts"), project.source("b.ts")]),
    );
    assert.equal(fs.existsSync(project.watched.get("c.ts")!), false);
    projectSignals.list(project.record, known, () =>
      assert.fail("no path is collected for signals that are known"),
    );
    projectSignals.remove(project.record);
    assert.deepEqual(fs.readdirSync(path.dirname(project.record)), [
      path.basename(project.record),
    ]);
  } finally {
    await host.bridge.close();
  }

  // 2. Two compilers of one process.
  const shared = await restore();
  const compilers = [0, 1].map(() =>
    openSignalHost(shared, { modules: true, passes: true }),
  );
  try {
    for (const compiler of compilers) compiler.build("a.ts");
    shared.moved();
    shared.edit("types.d.ts");
    const generation = shared.compile();
    for (const [index, told] of [["b.ts"], []].entries()) {
      const compiler = compilers[index]!;
      compiler.begin();
      compiler.compile(generation);
      compiler.deliver("a.ts");
      assert.deepEqual(shared.moved(), told, `compiler ${index}`);
    }
  } finally {
    for (const compiler of compilers) await compiler.bridge.close();
  }

  // 3. The inputs of a generation name its modules' signals.
  const unread = await restore();
  for (const name of unread.modules)
    fs.truncateSync(
      unread.watched.get(name)!,
      "00000000-0000-0000-0000-000000000000".length,
    );
  unread.moved();
  const blind = openSignalHost(unread, { modules: true, passes: true });
  try {
    blind.build("a.ts");
    assert.deepEqual(blind.hear("types.d.ts"), ["b.ts"]);
  } finally {
    await blind.bridge.close();
  }
}
