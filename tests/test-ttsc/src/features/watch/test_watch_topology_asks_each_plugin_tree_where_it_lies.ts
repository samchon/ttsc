import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";

/**
 * Verifies a watch learns for each plugin folder whether another computer
 * serves it (samchon/ttsc#4027).
 *
 * A link such as `C:\work` can lead to a share while the rest of the drive is
 * local. The watch once asked for the first folder of a drive alone, and every
 * later one took its answer.
 *
 * 1. Watch a local plugin and a served one on one drive. Name a source of each
 *    before the answer shows its change. The local one is not looked at again,
 *    and the event of the edit tells it. The served one is, and its change is
 *    found without another event.
 * 2. Repeat it with the served plugin first.
 * 3. In both sessions the system is asked once for each plugin, and not for the
 *    folders below it.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology opens both plugins and decides recorded events over real files. The case observes what waits, what is reported and which folders the system is asked about.
 * @evidence contracts/testing.md#independent-expectations The case decides which folder is served and writes each source only after the first look, so a second look alone can find it.
 * @evidence contracts/testing.md#distinguishing-cases Both folders share one root and differ in their place alone. A topology that asks once for a drive misses the edit of step 1 and waits for the local folder in step 2, and one that asks for every folder is seen in step 3.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects and recorded watchers. It ends the timers itself and starts no process.
 */
export async function test_watch_topology_asks_each_plugin_tree_where_it_lies(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("the local plugin first", () => watch("second"));
  await failures.rowAsync("the served plugin first", () => watch("first"));
  failures.throwIfFailed("a plugin took the answer of another one");
}

/** Take one session through every step, with one of its two plugins served. */
async function watch(served: "first" | "second"): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-plugin-place-"),
  );
  const tools = path.join(root, "tools");
  TestProject.writeFiles(root, {
    "main.ts": "export {};\n",
    "tools/first/inner/inner.go": "package inner\n",
    "tools/first/main.go": "package main\n",
    "tools/second/inner/inner.go": "package inner\n",
    "tools/second/main.go": "package main\n",
    // A pattern would have the watch of the sources enter the plugins too.
    "tsconfig.json": JSON.stringify({ files: ["main.ts"] }),
  });
  const members = [path.join(root, "main.ts")];
  const plugins = ["first", "second"].map((name) => path.join(tools, name));
  const asked: string[] = [];
  const changes: string[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    {
      cwd: root,
      files: [],
      projectRoot: root,
      tsconfig: path.join(root, "tsconfig.json"),
    },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: ({ kind, path: file }) =>
        changes.push(`${kind} ${file && path.basename(file)}`),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => members,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      network: (directory) => {
        const inside = path.relative(tools, directory);
        if (inside !== "" && !inside.startsWith("..")) asked.push(inside);
        return inside.split(path.sep)[0] === served;
      },
      platform: "linux",
      streams: () => false,
    },
  );
  /** Let everything that waits happen, and take what was reported. */
  const rest = async (): Promise<string[]> => {
    do await topology.whenIdle();
    while (expireAllTimers().length !== 0);
    return changes.splice(0);
  };
  try {
    topology.refresh(false, members, undefined, Number.MAX_SAFE_INTEGER);
    topology.setExtraInputs(plugins);
    assert.deepEqual(await rest(), [], "nothing changed since the build");
    assert.deepEqual(asked.sort(), ["first", "second"]);

    for (const plugin of plugins)
      for (const source of ["main.go", path.join("inner", "inner.go")]) {
        const name = path.basename(plugin);
        const file = path.join(plugin, source);
        deliverWatchEvent(recorder.watchers, file, "change");
        await topology.whenIdle();
        assert.deepEqual(changes, [], `${file}: nothing was written yet`);
        fs.appendFileSync(file, "// written before the first look\n");
        assert.deepEqual(
          expireAllTimers(),
          name === served ? [11_000] : [],
          `${file}: looked at again`,
        );
        assert.deepEqual(
          await rest(),
          name === served ? [`plugin ${name}`] : [],
          file,
        );
        // An event compares the whole plugin. A local system tells of each edit,
        // so the edit is decided before the next source is named.
        if (name === served) continue;
        deliverWatchEvent(recorder.watchers, file, "change");
        assert.deepEqual(
          await rest(),
          [`plugin ${path.basename(file)}`],
          `${file}: its own event tells the edit`,
        );
      }
  } finally {
    topology.close();
    assert.deepEqual(expireAllTimers(), [], "a closed watch waits");
  }
}
