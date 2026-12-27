import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies stable reports leave live directory registrations alone (#3529).
 *
 * 1. Start before a reporting build and repeat the first report.
 * 2. Extend the same array and reject the new directory once.
 * 3. Retry with the same report and create a file as the watch opens.
 *
 * @evidence contracts/testing.md#behavioral-verification A forwarding proxy observes traversals of the real watch registry during refresh. The opener controls admission and the registration window.
 * @evidence contracts/testing.md#independent-expectations Unchanged healthy roots need no traversal. The extra source appears after the report and only a successful opening can expose it.
 * @evidence contracts/testing.md#distinguishing-cases Settled reports, a mutated array and a repeated report with a missing watch separate when coverage can change.
 * @evidence contracts/testing.md#execution-ownership This unit uses a temporary project, recorded watches and an authored listing. No native subscription or compiler starts.
 */
export async function test_watch_topology_skips_settled_directory_registrations(): Promise<void> {
  const base = TestProject.physicalPath(TestProject.tmpdir("ttsc-settled-"));
  const root = path.join(base, "app");
  const tsconfig = path.join(root, "tsconfig.json");
  const main = path.join(root, "main.ts");
  const external = path.join(base, "external");
  const added = path.join(external, "added.ts");
  const late = path.join(external, "late.ts");
  fs.mkdirSync(root);
  fs.mkdirSync(external);
  fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
  fs.writeFileSync(main, "export {};");
  fs.writeFileSync(added, "export {};");
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const refused = new Error("directory unavailable");
  const errors: unknown[] = [];
  const changes: WatchInputChange[] = [];
  let attempts = 0;
  let listed = 0;
  const core = new WatchTopology(
    { cwd: root, projectRoot: root, files: [], tsconfig },
    {
      onError: (_, error) => errors.push(error),
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => assert.fail("unexpected topology change"),
    },
    (location, recursive, listener) => {
      if (location === external) {
        if (++attempts === 1) throw refused;
        fs.writeFileSync(late, "export {};");
      }
      return recorder.openDirectoryWatch(location, recursive, listener);
    },
    recorder.openFileWatch,
    undefined,
    () => {
      ++listed;
      return [main, added, late];
    },
    undefined,
    undefined,
    undefined,
    undefined,
    { platform: "linux", streams: () => true },
  );
  let scans = 0;
  const registry = new Proxy(core["directoryWatchers"], {
    get(target, key) {
      if (
        key === Symbol.iterator ||
        key === "entries" ||
        key === "keys" ||
        key === "values" ||
        key === "forEach"
      )
        ++scans;
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const topology = new Proxy(core, {
    get(target, key, receiver) {
      if (key === "directoryWatchers") return registry;
      return Reflect.get(target, key, receiver);
    },
  });
  try {
    const report = [main];
    topology.refresh(false, undefined, "reportFollows");
    await topology.whenIdle();
    topology.refresh(false, report, undefined, Number.MAX_SAFE_INTEGER);
    await topology.whenIdle();
    assert.ok(scans > 0 && registry.size > 0);
    scans = 0;
    for (let build = 0; build < 3; ++build) {
      topology.refresh(true, report);
      await topology.whenIdle();
    }
    assert.equal(scans, 0, "revisited settled directory registrations");
    assert.equal(listed, 0);
    report.push(added);
    topology.refresh(false, report, undefined, 1);
    await topology.whenIdle();
    assert.deepEqual(errors, [refused]);
    assert.equal(attempts, 1);
    assert.equal(listed, 0);
    topology.refresh(false, report, undefined, 1);
    await topology.whenIdle();
    assert.equal(attempts, 2);
    assert.equal(listed, 1);
    assert.deepEqual(changes, [
      { invalidate: true, kind: "compiler", path: late },
    ]);
  } finally {
    topology.close();
  }
}
