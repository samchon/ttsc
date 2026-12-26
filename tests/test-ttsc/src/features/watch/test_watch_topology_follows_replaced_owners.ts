import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the name of a watched directory can report its loss (#3226).
 *
 * 1. Watch a member outside the project. Remove a child with its parent's
 *    name and keep the parent's watch.
 * 2. Replace the parent with a directory containing another such child.
 *    Its new member must be checked and watched.
 * 3. Remove the replacement. Tell only its watcher and require invalidation
 *    of the lost member.
 *
 * @evidence contracts/testing.md#behavioral-verification Recorded directory callbacks and a resident membership answer drive the production topology over real moves.
 * @evidence contracts/testing.md#independent-expectations Moving only the child leaves the member unchanged. Moving the parent changes the member's bytes, then removes it.
 * @evidence contracts/testing.md#distinguishing-cases Both an existing and a missing child can accompany a directory event. Only the directory's identity distinguishes the replacement.
 * @evidence contracts/testing.md#execution-ownership The unit provides the compiler listing and delivers events explicitly. Nothing starts a compiler or OS watcher.
 */
export async function test_watch_topology_follows_replaced_owners(): Promise<void> {
  for (const platform of ["linux", "darwin"] as const) {
    const base = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-watch-own-name-"),
    );
    const write = (name: string, text: string): string => {
      const file = path.join(base, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const config = write("project/tsconfig.json", '{"files":[]}');
    const main = write("project/main.ts", "export {};");
    const member = write("lib/value.ts", "export const value = 1;");
    const child = write("lib/lib", "");
    const location = path.dirname(member);
    const root = path.dirname(config);
    const members = [main, member];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    const topology = new WatchTopology(
      { cwd: root, files: [], tsconfig: config },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onMembershipCandidates: async () => "same",
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => members,
      undefined,
      undefined,
      async () => members,
      undefined,
      { platform, streams: () => true },
    );
    const owner = () => {
      const active = recorder.watchers.filter(
        (watch) => watch.active && watch.location === location,
      );
      assert.equal(active.length, 1);
      return active[0]!;
    };
    const tell = async () => {
      owner().listener("rename", "lib");
      await topology.whenIdle();
      return changes.splice(0);
    };
    try {
      topology.refresh(false);
      await topology.whenIdle();
      const first = owner();
      fs.unlinkSync(child);
      assert.deepEqual(await tell(), []);
      assert.equal(owner(), first);

      fs.renameSync(location, path.join(base, "original"));
      write("lib/lib", "");
      write("lib/value.ts", "export const value = 2;");
      assert.deepEqual(
        await tell(),
        [{ kind: "compiler", path: member }],
        "missing member after directory loss and replacement",
      );
      assert.ok(!first.active);
      assert.notEqual(owner(), first);

      fs.renameSync(location, path.join(base, "replacement"));
      const removed = await tell();
      assert.deepEqual(
        removed.filter((change) => change.path === member),
        [{ invalidate: true, kind: "compiler", path: member }],
        "missing member after directory loss",
      );
      assert.ok(removed.every((change) => change.path !== main));
    } finally {
      topology.close();
    }
  }
}
