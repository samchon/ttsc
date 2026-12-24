import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { createSignalProject } from "../../internal/createSignalProject";
import { openSignalHost } from "../../internal/openSignalHost";

/**
 * Verifies which signals a watch bridge moves for a change, and when, for a
 * host that watches one signal per module (samchon/ttsc#2669).
 *
 * All modules of a project shared one file, so one edit ran all of them. The
 * delivery wrote that file while the host was still building, so it ran them
 * twice.
 *
 * 1. Edit a declaration, a leaf and an imported module: assert which signals move,
 *    that no delivery moves one, and that a request repeats until a build
 *    begins.
 * 2. Edit during a build, before its compile reads the change and after: assert
 *    that nothing moves inside a build unless the change arrived during it.
 * 3. Edit an input nothing reads, and any input after a failed delivery: assert
 *    that one module probes, and that the failed one runs again.
 * 4. Let a module leave the build, delete one, and delete all signals beside the
 *    session: assert that the remaining ones still run.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge, registration and signal files run over a temporary project. Every assertion reads the files a host would watch.
 * @evidence contracts/testing.md#independent-expectations Each expected list is written from the import relations of the project, and each moment from when a host takes its baseline.
 * @evidence contracts/testing.md#distinguishing-cases A leaf, an imported module, a declaration, an unread input, a failed delivery, a dropped and a deleted module, and changes before, during and after a build. Hosts that ask, pooled workers, restored sessions and a change all modules read have cases of their own.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Changes are reported through the bridge's own entry, timers are scripted, and no process, bundler or native watch opens.
 */
export async function test_watch_bridge_runs_only_the_modules_a_change_reaches(): Promise<void> {
  const project = createSignalProject();
  const host = openSignalHost(project, { modules: true, passes: true });
  const settled = (label: string): void => {
    assert.deepEqual(project.moved(), [], `${label}: a delivery moves nothing`);
    assert.deepEqual(host.overdue(), [], `${label}: nothing is owed`);
  };
  try {
    const first = host.build(...project.modules);
    // A module an adapter without signals delivered depends on the record.
    assert.equal(readProjectRecordFile(project.record)?.signal, 1);
    for (const [name, file] of project.watched)
      assert.ok(
        fs.statSync(file).mtimeMs < performance.timeOrigin,
        `${name}: a new signal is older than the build that names it`,
      );
    settled("the first build");
    assert.equal(host.owes("a.ts", first.get("a.ts")), false);

    // 1. A declaration runs its reader, and again until a build begins.
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    assert.equal(host.owes("b.ts", first.get("b.ts")), true);
    assert.equal(host.owes("a.ts", first.get("a.ts")), false);
    assert.deepEqual(host.advance(49), []);
    assert.deepEqual(host.advance(1), ["b.ts"]);
    assert.deepEqual(host.advance(200), ["b.ts"], "with a growing delay");
    host.begin();
    assert.deepEqual(host.overdue(), [], "no request inside a build");
    host.deliver("b.ts");
    host.bridge.compiled(() => true);
    settled("a declaration");

    // A module the host watches itself is only asked for when it stays away.
    assert.deepEqual(host.hear("b.ts"), []);
    assert.deepEqual(host.advance(999), []);
    assert.deepEqual(host.advance(1), ["b.ts"]);
    host.build("b.ts");
    settled("a leaf");
    assert.deepEqual(host.hear("a.ts"), ["c.ts"], "its importer runs too");
    host.build("a.ts", "c.ts");
    settled("an imported module");

    // 2. The change arrives after the build delivered its reader.
    host.begin();
    host.deliver("b.ts");
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    assert.equal(host.deliver("b.ts"), undefined, "still the older state");
    assert.deepEqual(host.overdue(), []);
    host.bridge.compiled(() => true);
    assert.deepEqual(host.advance(50), ["b.ts"]);
    host.build("b.ts");
    settled("a change during a build");

    // The compile reads a change that no watcher has reported.
    project.edit("types.d.ts");
    host.begin();
    host.deliver("a.ts");
    assert.deepEqual(project.moved(), ["b.ts"]);
    host.deliver("b.ts");
    host.bridge.compiled(() => true);
    settled("an unreported change");

    // 3. Only a compile shows whether an unread input is read now.
    assert.deepEqual(host.hear("loose.d.ts"), [], "its host may build anyway");
    assert.deepEqual(host.advance(999), []);
    assert.deepEqual(host.advance(1), ["a.ts"], "one module probes");
    host.build("a.ts");
    settled("an unread input");

    // Any change may repair a module that failed.
    host.begin();
    host.deliver("b.ts", true);
    host.bridge.compiled(() => true);
    settled("a failure");
    assert.deepEqual(host.hear("a.ts"), ["b.ts", "c.ts"]);
    host.build(...project.modules);
    settled("a repair");

    // 4. A module that left the build, and one that left the disk.
    host.begin();
    host.bridge.compiled((file) => file !== project.watched.get("c.ts"));
    assert.deepEqual(host.hear("a.ts"), ["c.ts"], "a cache may still hold it");
    host.build("a.ts");
    settled("a module outside the build");
    host.bridge.changed(project.edit("b.ts"));
    fs.unlinkSync(project.source("b.ts"));
    settled("a deleted module");
    assert.equal(readProjectRecordFile(project.record)?.signal, 1);

    // `ttsc clean` beside the running session takes the files, not the runs.
    host.build("a.ts", "c.ts");
    fs.rmSync(path.dirname(project.record), { recursive: true });
    assert.deepEqual(host.hear("a.ts"), ["c.ts"]);
  } finally {
    await host.bridge.close();
  }
}
