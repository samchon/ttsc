import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an input behind a link to the root of a volume opens no watch on
 * that root, and is polled instead.
 *
 * A recursive watch there hears every change of the volume, for one file of the
 * project.
 *
 * 1. Link a folder of the project to the root of another volume, and register a
 *    missing input below the link.
 * 2. Assert that only the project is watched and that a poll reports nothing.
 * 3. Replace the link by a folder that holds the input, and assert that the next
 *    poll reports its owner.
 *
 * @evidence contracts/testing.md#behavioral-verification The observer runs over a real link. The supplied watch records each root it is asked for, and the supplied poll is called by the test.
 * @evidence contracts/testing.md#independent-expectations The root of a volume is its own parent, and no project owns it. The input appears when a folder takes the place of the link.
 * @evidence contracts/testing.md#distinguishing-cases On Windows the volume is another drive, which holds no part of the project. A system with one root, or a machine with one drive, links to the root above the project, which the observer refused before.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that writes below its temporary folder only. No native watch, timer or process runs.
 */
export async function test_a_link_to_a_volume_root_opens_no_watch_there(): Promise<void> {
  const project = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-volume-root-"),
  );
  const link = path.join(project, "volume");
  fs.symlinkSync(
    volumeRoot(project),
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
  const input = path.join(link, path.basename(project), "input.ts");
  const owner = path.join(project, "owner");

  const watched: string[] = [];
  const reports: string[] = [];
  let poll!: () => void;
  const observer = createInputObserver(
    ({ reload }) => reports.push(...reload),
    {
      caseSensitive: () => true,
      watch(directory) {
        watched.push(directory);
        return { close() {} };
      },
      poll(listener) {
        poll = listener;
        return { close() {} };
      },
    },
  );
  try {
    observer.open(project, false);
    observer.replace(owner, [
      {
        file: input,
        evidence: {
          identity: input,
          missing: true,
          state: {
            codec: "predicates",
            observation: { fileExists: false },
          },
        },
      },
    ]);
    assert.deepEqual(watched, [project], "no watch opens on a whole volume");
    poll();
    assert.deepEqual(reports, []);

    fs.unlinkSync(link);
    fs.mkdirSync(path.dirname(input), { recursive: true });
    fs.writeFileSync(input, "export {};\n");
    poll();
    assert.deepEqual(reports, [owner], "the poll reports the input");
  } finally {
    await observer.dispose();
  }
}

/** The root of a volume that does not hold `project`, where there is one. */
function volumeRoot(project: string): string {
  const own = path.parse(project).root;
  if (process.platform !== "win32") return own;
  return (
    [..."CDEFGHIJKLMNOPQRSTUVWXYZ"]
      .map((letter) => `${letter}:\\`)
      .find(
        (root) =>
          root.toLowerCase() !== own.toLowerCase() && fs.existsSync(root),
      ) ?? own
  );
}
