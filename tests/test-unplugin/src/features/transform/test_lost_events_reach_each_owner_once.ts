import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { LINUX_WATCH_HELPER } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/LINUX_WATCH_HELPER";
import { getLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/getLinuxWatchHelper";
import { openLinuxDirectoryObserver } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/openLinuxDirectoryObserver";
import { subscribeLinuxDirectoryWatch } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/subscribeLinuxDirectoryWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { observerWaves } from "../../internal/observerWaves";
import { supplyHelperProcess } from "../../internal/watch-broker/supplyHelperProcess";

/**
 * Verifies one overflow of the Linux helper costs its owners one event, however
 * many directories they watch, and that a repeated loss adds no work to them.
 *
 * The helper has one queue for all directories and reports its overflow to
 * every watch at once. An observer that passed each report on would call its
 * owner once for every directory of the project.
 *
 * 1. Watch a tree of many directories, lose the events, and count the calls.
 * 2. Repeat it after two directories vanished whose watches opened earlier.
 * 3. Send many losses to both trackers, and count what they recorded.
 * 4. Send many losses to an input observer, and count its deliveries.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer runs whole over a supplied helper process and a real tree. The trackers and the input observer receive the losses through the watch they opened.
 * @evidence contracts/testing.md#independent-expectations One loss is one fact, so the count must not follow the number of directories. A vanished directory ends only its own watch, so each adds the one call that tells of it.
 * @evidence contracts/testing.md#distinguishing-cases The tree has far more directories than expected calls, and vanished directories raise the count by exactly their number.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that covers the Linux path on every system. The process is supplied, and the holder of the process is restored.
 */
export async function test_lost_events_reach_each_owner_once(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-lost-events-"),
  );
  TestProject.writeFiles(
    root,
    Object.fromEntries(
      Array.from({ length: DIRECTORIES }, (_, index) => [
        `d${index}/a.ts`,
        "export {};\n",
      ]),
    ),
  );
  const previous = LINUX_WATCH_HELPER.current;
  const start = () => {
    const processes = supplyHelperProcess();
    LINUX_WATCH_HELPER.current = undefined;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
    const helper = getLinuxWatchHelper({
      resolveBinary: () => BINARY,
      spawn: processes.spawn,
    });
    assert.ok(helper);
    const child = processes.children[0]!;
    const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
    return {
      helper,
      /** Answer each request until the helper receives no other one. */
      answer: async (): Promise<void> => {
        for (let quiet = 0; quiet < 3; ) {
          const lines = String(child.stdin.read() ?? "")
            .split("\n")
            .filter(Boolean);
          quiet = lines.length === 0 ? quiet + 1 : 0;
          for (const line of lines) {
            const { id, op } = JSON.parse(line) as { id: number; op: string };
            if (op === "remove") continue;
            child.stdout.write(
              JSON.stringify(
                op === "sync" ? { id, synced: true } : { id, ready: true },
              ) + "\n",
            );
          }
          await turn();
        }
      },
      overflow: async (): Promise<void> => {
        child.stdout.write(JSON.stringify({ overflow: true }) + "\n");
        await turn();
        await turn();
      },
    };
  };
  const observe = () => {
    const heard: [string, string | null][] = [];
    const losses: string[] = [];
    const observer = openLinuxDirectoryObserver(
      root,
      () => true,
      (type, file) => heard.push([type, file]),
      () => losses.push("lost"),
    );
    return { heard, losses, observer };
  };
  try {
    const whole = start();
    const first = observe();
    await whole.answer();
    assert.equal(await first.observer.ready, true);
    assert.equal(whole.helper.subscriptions.size, DIRECTORIES + 1);
    await whole.overflow();
    assert.deepEqual(first.heard, [["rename", null]]);
    assert.deepEqual(first.losses, ["lost"]);
    first.observer.close();

    // Other owners opened these two first, so they hear the overflow first.
    const partial = start();
    for (const name of ["d0", "d1"])
      subscribeLinuxDirectoryWatch(
        path.join(root, name),
        () => undefined,
        () => undefined,
      );
    const second = observe();
    await partial.answer();
    assert.equal(await second.observer.ready, true);
    for (const name of ["d0", "d1"])
      fs.rmSync(path.join(root, name), { recursive: true });
    await partial.overflow();
    assert.deepEqual(second.heard, [
      ["rename", null],
      ["rename", null],
      ["rename", null],
    ]);
    assert.deepEqual(second.losses, ["lost"]);
    second.observer.close();
  } finally {
    LINUX_WATCH_HELPER.current = previous;
    LINUX_WATCH_HELPER.refused.delete(BINARY);
  }

  const file = path.join(root, "d2", "a.ts");
  const watches: {
    directory: string;
    listener: (type: string, name: string | null) => void;
  }[] = [];
  const filesystem = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    caseSensitive: () => true,
    watch: (
      directory: string,
      listener: (type: string, name: string | null) => void,
    ) => {
      watches.push({ directory, listener });
      return { close: () => undefined };
    },
  };
  for (const open of [
    () =>
      createProjectMutationTracker(
        [{ path: root, relevant: true, signature: "" }],
        new Set(),
        filesystem,
      ),
    () =>
      createHostInputMutationTracker(
        [file],
        filesystem,
        new Set(),
        "all",
        root,
      ),
  ]) {
    const tracker = await open();
    const opened = watches.splice(0);
    assert.notEqual(opened.length, 0);
    for (let count = 0; count < LOSSES; ++count)
      for (const { listener } of opened) listener("rename", null);
    assert.equal(tracker.membershipChanged, true);
    assert.deepEqual(
      [...tracker.changes].sort(),
      opened.map(({ directory }) => directory).sort(),
      "a repeated loss is recorded once",
    );
    tracker.close();
  }

  const deliveries: string[][] = [];
  let lose: (() => void) | undefined;
  const inputs = createInputObserver(
    ({ reload }) => deliveries.push([...reload]),
    {
      caseSensitive: () => true,
      poll: () => ({ close: () => undefined }),
      watch: (_root, event) => {
        lose = () => event("rename", null);
        return { close: () => undefined };
      },
    },
  );
  try {
    const owner = path.join(root, "main.ts");
    inputs.open(root, false);
    inputs.replace(owner, [{ file }], false, inputs.begin());
    await observerWaves();
    deliveries.length = 0;
    fs.writeFileSync(file, "export const changed = true;\n");
    assert.ok(lose);
    for (let count = 0; count < LOSSES; ++count) lose();
    await observerWaves();
    assert.deepEqual(deliveries, [[owner]]);
  } finally {
    await inputs.dispose();
  }
}

const BINARY = "/supplied/ttsc-lost-events";

/** Directories below the root, far more than the calls a loss may cost. */
const DIRECTORIES = 40;

/** Losses that one owner hears in a single turn. */
const LOSSES = 100;
