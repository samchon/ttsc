import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";

/** How far the clock of the server is ahead. */
const AHEAD_MS = 10_000;

/**
 * Verifies the first build of a project on a network drive starts no second one
 * for the sources it read (samchon/ttsc#4009).
 *
 * The clock of a server can differ from the one of this computer. The watch
 * once took every source of the day for changed after the build began, since it
 * did not know the difference. The next build then ran without an edit.
 *
 * 1. Put a source on a drive whose server is ten seconds ahead, ten seconds before
 *    a build begins. Save another one after that, and report both. Only the
 *    second one starts a build.
 * 2. Repeat it on a drive that tells no time. Both sources start a build, since
 *    nothing tells which of them the build has read.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology applies the first report of a build. The case observes what it announces.
 * @evidence contracts/testing.md#independent-expectations The case writes each source at a known side of the build's start and gives it the time that its server would write.
 * @evidence contracts/testing.md#distinguishing-cases A topology that never asks the server announces both sources in step 1, and so does one that ignores the difference it was told. One that trusts every source of a report announces none. Step 2 keeps the rule without a clock.
 * @evidence contracts/testing.md#execution-ownership A source unit with its own temporary projects, recorded watchers and a supplied clock. It ends the timers itself and starts no process.
 */
export async function test_watch_topology_builds_once_on_a_drive_that_tells_its_time(): Promise<void> {
  assert.deepEqual(await firstReport(true), ["compiler late.ts"]);
  assert.deepEqual(await firstReport(false), [
    "compiler late.ts",
    "compiler main.ts",
  ]);
}

/** What the first report of a build announces, each once and sorted. */
async function firstReport(told: boolean): Promise<string[]> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-watch-once-"));
  const main = path.join(root, "main.ts");
  const late = path.join(root, "late.ts");
  // The server is ahead, so the present time is what it wrote ten seconds ago.
  TestProject.writeFiles(root, {
    "main.ts": "export {};\n",
    "tsconfig.json": JSON.stringify({ include: ["*.ts"] }),
  });
  const changes = new Set<string>();
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const device = fs.statSync(root, { bigint: true }).dev;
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
        changes.add(`${kind} ${file && path.basename(file)}`),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => [main, late],
    undefined,
    undefined,
    undefined,
    undefined,
    {
      ...(told
        ? {
            clock: () =>
              new Map([[device, BigInt(Date.now() + AHEAD_MS) * 1_000_000n]]),
          }
        : {}),
      network: () => true,
      platform: "linux",
      streams: () => false,
    },
  );
  /** Settle everything that waits. */
  const rest = async (): Promise<void> => {
    do await topology.whenIdle();
    while (expireAllTimers().length !== 0);
  };
  try {
    topology.refresh(false, undefined, "reportFollows");
    await rest();
    assert.deepEqual([...changes], [], "nothing changed before the build");

    const startedAt = Date.now();
    fs.writeFileSync(late, "export {};\n");
    const stamp = new Date(Date.now() + AHEAD_MS);
    fs.utimesSync(late, stamp, stamp);
    topology.refresh(true, [main, late], undefined, startedAt, startedAt);
    await rest();
    return [...changes].sort();
  } finally {
    topology.close();
    assert.deepEqual(expireAllTimers(), [], "a closed watch waits");
  }
}
