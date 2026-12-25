import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { watchChangeWaited } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchChangeWaited";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the time a change waited in macOS counts toward the wait of its
 * batch, and that a file time which proves nothing never shortens that wait.
 *
 * The event streams hold a change back for up to 100 ms, and the batch waited
 * its 60 ms again after that (samchon/ttsc#2934).
 *
 * 1. Give a file a known time and ask at authored moments after it: the time
 *    counts except its first 10 ms, and not at all before it or over a second
 *    later.
 * 2. Ask about a time of whole seconds, a directory, a missing file and no path.
 * 3. Ask on other systems, which deliver at once.
 *
 * @evidence contracts/testing.md#behavioral-verification The rule the loop asks is called with real files whose times were set.
 * @evidence contracts/testing.md#independent-expectations Each wait is written beside the authored distance between the file's time and the asked moment.
 * @evidence contracts/testing.md#distinguishing-cases Both ends of the counted range, a clock behind the file, a rounded time, entries that are no file, and three systems.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary files and authors the moments, so no time passes.
 */
export const test_watch_counts_what_a_change_waited_in_the_system =
  (): void => {
    const root = TestProject.tmpdir("ttsc-watch-waited-");
    const file = path.join(root, "main.ts");
    fs.writeFileSync(file, "export {};\n");
    // Later than the change time the system sets itself, which counts too.
    const second = (Math.floor(Date.now() / 1_000) + 3_600) * 1_000;
    const changedAt = second + 500;
    fs.utimesSync(file, changedAt / 1_000, changedAt / 1_000);
    const waited = (
      location: string | undefined,
      after: number,
      platform: NodeJS.Platform = "darwin",
    ): number =>
      Math.round(
        watchChangeWaited(
          {
            kind: "compiler",
            ...(location === undefined ? {} : { path: location }),
          },
          changedAt + after,
          platform,
        ),
      );

    // 1.
    for (const [after, expected] of [
      [-5_000, 0],
      [0, 0],
      [8, 0],
      [40, 30],
      [100, 90],
      [990, 980],
      [1_100, 0],
      [60_000, 0],
    ] as const)
      assert.equal(waited(file, after), expected, `${after} ms after it`);

    // 2.
    assert.equal(waited(undefined, 100), 0, "a change without a path");
    assert.equal(waited(path.join(root, "gone.ts"), 100), 0, "a missing file");
    fs.utimesSync(root, changedAt / 1_000, changedAt / 1_000);
    assert.equal(waited(root, 100), 0, "a directory");
    assert.equal(watchChangeWaited(undefined, changedAt, "darwin"), 0);
    // 3.
    for (const platform of ["linux", "win32"] as const)
      assert.equal(waited(file, 100, platform), 0, platform);
    // 2.
    fs.utimesSync(file, second / 1_000, second / 1_000);
    assert.equal(waited(file, -400), 0, "a rounded time");
  };
