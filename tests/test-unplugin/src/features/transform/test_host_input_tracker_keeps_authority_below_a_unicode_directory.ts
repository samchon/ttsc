import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostInputMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createHostInputMutationTracker";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a write to an unrelated file keeps the tracker's authority in a
 * project whose own path, or one of whose inputs, has a name outside ASCII.
 *
 * Only the name in an event can be another spelling of an input. The path above
 * the watched directory is the same for all of its events, so it says nothing
 * about any of them. Withdrawing authority for it made every event of such a
 * project cost a check of the whole snapshot.
 *
 * 1. Track an input below a directory with a Korean name, by its own directory and
 *    by the project root, and an input with a Korean name in an ASCII project.
 * 2. Change an unrelated file beside each and assert that authority stays.
 * 3. Change a removed file and one with a Korean name, and assert that each of
 *    them withdraws it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real tracker classifies events that arrive through its watch operation over real files.
 * @evidence contracts/testing.md#independent-expectations The changed file exists under one name of its own, so it cannot be the input. A name that no longer exists, or another Unicode name, can be.
 * @evidence contracts/testing.md#distinguishing-cases A Unicode ancestor, a Unicode input and a Unicode event are separate, and so are a watch on one directory and one on the whole project.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary tree with a supplied watch operation; no native watcher starts.
 */
export async function test_host_input_tracker_keeps_authority_below_a_unicode_directory(): Promise<void> {
  const base = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-host-tracker-unicode-"),
  );
  for (const [directory, name, whole] of [
    ["프로젝트", "input.json", false],
    ["프로젝트", "input.json", true],
    ["project", "입력.json", true],
  ] as const) {
    const root = path.join(base, directory);
    const input = path.join(root, name);
    fs.mkdirSync(root, { recursive: true });
    for (const file of [name, "asset.txt", "그림.txt"])
      fs.writeFileSync(path.join(root, file), "{}");
    for (const [event, kept] of [
      ["asset.txt", true],
      ["removed.txt", false],
      ["그림.txt", false],
    ] as const) {
      const label = `${directory}/${name} hears ${event}, whole=${whole}`;
      const listeners = new Map<
        string,
        (event: string, filename: string | null) => void
      >();
      const tracker = await createHostInputMutationTracker(
        [input],
        {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          caseSensitive: () => true,
          watch: (watched, notify) => {
            listeners.set(watched, notify);
            return { close: () => undefined };
          },
        },
        new Set([input]),
        "all",
        whole ? root : undefined,
      );
      try {
        assert.equal(tracker.failed, false, label);
        const listener = listeners.get(root);
        assert.ok(listener, label);
        listener("change", event);
        assert.equal(
          tracker.unverified,
          kept ? undefined : true,
          `authority after ${label}`,
        );
        assert.deepEqual([...tracker.changes], [], label);
      } finally {
        tracker.close();
      }
    }
  }
}
