import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a report member the project-input lane read before its build began
 * needs no rebuild, while one that lane did not hear at the bytes on disk
 * does.
 *
 * A JSON contract created in a directory no compiler watcher hears reaches the
 * watch through the project-input lane, which reads it and starts the build
 * that compiles it. That build's report added it again as a member nothing
 * heard, and a file written within the timestamp slack of the build's start
 * counted as an edit after the read, rebuilding once more for nothing.
 *
 * 1. Declare one project-input glob per sibling directory of the project, so no
 *    compiler watcher hears any, and create a contract in the first.
 * 2. Apply a report adding it, begun after the lane read it and within the
 *    file-time slack of its last write: assert no change.
 * 3. Create a second contract, rewrite it, apply a report adding it, then deliver
 *    the rewrite to the watchers of that moment: assert a rebuild.
 * 4. Create a third contract and apply a report begun before the lane read it:
 *    assert it rebuilds as that member's edit.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides reports over a real project with recorded watchers; the input changes it reports are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The fixture fixes when the lane read each contract relative to each build's start and whether bytes moved after that read, so each expectation follows from the issue's contract rather than from the implementation.
 * @evidence contracts/testing.md#distinguishing-cases A contract the lane read before the build at unchanged bytes needs no rebuild; one rewritten after that read, or read only after the build began, rebuilds. Every contract's last write lies within the file-time slack of its build's start; unrepaired, the first case also rebuilt as an edit of first/openapi.json.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_trusts_a_project_input_its_lane_read_before_the_build(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-lane-read-"),
  );
  const project = path.join(root, "app");
  const main = path.join(project, "src", "main.ts");
  fs.mkdirSync(path.dirname(main), { recursive: true });
  fs.writeFileSync(main, "export const main = 1;\n");
  const config = path.join(project, "tsconfig.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      compilerOptions: { noEmit: true, resolveJsonModule: true },
      include: ["src"],
    }),
  );

  const changes: WatchInputChange[] = [];
  // What the compiler reads now, which a listing answers as a report does.
  let members = [main];
  const report = (files: string[], since: number) => {
    members = files;
    topology.refresh(true, files, undefined, since);
  };
  const { openDirectoryWatch, openFileWatch, watchers } = recordWatchers(
    watchDirectoryThroughFsWatch,
  );
  const topology = new WatchTopology(
    {
      cwd: project,
      emit: false,
      files: [],
      projectRoot: project,
      tsconfig: config,
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    openDirectoryWatch,
    openFileWatch,
    fs.readdirSync,
    () => members,
  );
  const settled = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await settleWatchEvents();
  };
  const compilerEdits = () =>
    changes.filter((change) => change.kind === "compiler" && "path" in change);
  try {
    topology.refresh(false);
    await settled();
    const compilerWatchers = [...watchers];
    // One directory per contract, so no contract's directory lies below
    // another's, which a recursive compiler watcher would hear.
    const directories = ["first", "second", "third"].map((name) => {
      const directory = path.join(root, name);
      fs.mkdirSync(directory);
      return directory;
    });
    topology.setProjectInputs({
      files: [],
      globs: directories.map((directory) =>
        path.join(directory, "**", "*.json"),
      ),
      root: project,
    });
    await settled();
    assert.ok(
      watchers.some(
        (watcher) => watcher.active && !compilerWatchers.includes(watcher),
      ),
      "no project watcher was installed",
    );
    assert.ok(
      compilerWatchers.every((watcher) =>
        directories.every((directory) => {
          const relative = path.relative(watcher.location, directory);
          return relative.startsWith("..") || path.isAbsolute(relative);
        }),
      ),
      "no compiler watcher may hear a contract directory",
    );
    const active = () => watchers.filter((watcher) => watcher.active);
    const create = async (directory: string) => {
      const file = path.join(directory, "openapi.json");
      fs.writeFileSync(file, `{"name":"${path.basename(directory)}"}\n`);
      deliverWatchEvent(active(), file, "rename");
      await settled();
      return file;
    };

    // 1-2. The lane read the contract before the build began.
    const first = await create(directories[0]!);
    assert.ok(
      changes.some((change) => change.kind === "project"),
      `the lane reports the created contract: ${JSON.stringify(changes)}`,
    );
    changes.length = 0;
    // The build began right after the contract's last write, within the slack
    // a file time keeps, so that time alone cannot tell it read the contract.
    const read = Date.now();
    const written = (read - 50) / 1_000;
    fs.utimesSync(first, written, written);
    report([main, first], read);
    await settled();
    // A copy, so the assertion does not narrow the list the later steps fill.
    assert.deepEqual(
      [...changes],
      [],
      "a contract the lane read before the build began needs no rebuild",
    );

    // 3. Bytes moved after the lane read them, and their event reaches the
    // watchers of that moment only after the report.
    const second = await create(directories[1]!);
    changes.length = 0;
    const begun = Date.now();
    fs.writeFileSync(second, '{"name":"rewritten"}\n');
    const hearing = active();
    report([main, first, second], begun);
    await settled();
    deliverWatchEvent(hearing, second, "change");
    await settled();
    assert.ok(
      changes.some((change) => "path" in change && change.path === second),
      `bytes the lane never read rebuild: ${JSON.stringify(changes)}`,
    );

    // 4. The lane read the contract only after the build began.
    const started = Date.now() - 1;
    const third = await create(directories[2]!);
    changes.length = 0;
    report([main, first, second, third], started);
    await settled();
    assert.deepEqual(
      compilerEdits(),
      [{ kind: "compiler", path: third }],
      `a contract read after the build began rebuilds as its edit: ${JSON.stringify(changes)}`,
    );
  } finally {
    topology.close();
  }
  assert.ok(watchers.every((watcher) => !watcher.active));
}
