import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a macOS change event can replace a file's physical owner (#3226).
 *
 * 1. Replace a member with equal bytes while the fallback backend owns a file
 *    watch. Report only a change through its directory.
 * 2. With streams, replace a file by a link and send the early hint first. Move
 *    the link to another owner, then replace it with an ordinary file.
 * 3. Edit each new owner through its watch. An unchanged owner keeps its watch and
 *    each edit reaches the compiler once.
 * 4. Move the file behind a link without changing its inode. Deliver only an
 *    unnamed event, then edit the target through the new subscription.
 *
 * @evidence contracts/testing.md#behavioral-verification Recorded subscriptions show the active physical target. The real topology reads each owner and delivers edits through the declared member.
 * @evidence contracts/testing.md#independent-expectations Identical bytes do not change the program. Each later append changes only the current target. The sole declared member keeps its name, so the resident host can confirm unchanged membership.
 * @evidence contracts/testing.md#distinguishing-cases The fallback watches ordinary members. Streams need only links. An early hint can consume the new stamp before the stream rechecks the kind. A gap must restore link coverage without a fresh listing that would reopen missing watches.
 * @evidence contracts/testing.md#execution-ownership Authored macOS delivery runs in process. The file-link part runs outside Windows because Windows file links can require special privileges.
 */
export async function test_watch_topology_rebinds_changed_file_links(): Promise<void> {
  for (const streams of [false, true]) {
    if (streams && process.platform === "win32") continue;
    const base = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-watch-file-owner-"),
    );
    const root = path.join(base, "project");
    fs.mkdirSync(root);
    const member = path.join(root, "main.ts");
    const tsconfig = path.join(root, "tsconfig.json");
    const first = path.join(base, "first.ts");
    const second = path.join(base, "second.ts");
    fs.writeFileSync(tsconfig, '{"files":["main.ts"]}');
    for (const file of [member, first, second])
      fs.writeFileSync(file, "export {};");
    const recorded = recordWatchers(watchDirectoryThroughFsWatch);
    const early = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    let listings = 0;
    const list = (): string[] => {
      ++listings;
      return [member];
    };
    const topology = new WatchTopology(
      { cwd: root, files: [], tsconfig },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        // The gap can raise a question about a missing package.json.
        onMembershipCandidates: async () => "same",
        onTopologyChange: () => undefined,
      },
      recorded.openDirectoryWatch,
      recorded.openFileWatch,
      fs.readdirSync,
      list,
      undefined,
      undefined,
      async () => list(),
      undefined,
      { platform: "darwin", streams: () => streams },
    );
    topology.hearEditsEarly(early.openFileWatch);
    const active = (file: string) =>
      recorded.watchers.filter((one) => one.active && one.location === file);
    const tell = async () => {
      active(root)[0]!.listener("change", "main.ts");
      await topology.whenIdle();
      assert.deepEqual(changes, []);
    };
    try {
      topology.refresh(false);
      await topology.whenIdle();
      if (streams) {
        fs.renameSync(member, path.join(base, "old.ts"));
        fs.symlinkSync(first, member);
        const hint = early.watchers.find((one) => one.location === root);
        assert.ok(hint);
        hint.listener("change", "main.ts");
        await tell();
        assert.equal(active(first).length, 1, "missing new link watch");
        fs.unlinkSync(member);
        fs.symlinkSync(second, member);
      } else fs.renameSync(second, member);
      const old = active(streams ? first : member)[0]!;
      await tell();
      assert.equal(old.active, false, "file watch stayed with the old owner");
      const target = streams ? second : member;
      const [current] = active(target);
      assert.ok(current);
      await tell();
      assert.deepEqual(active(target), [current]);
      fs.appendFileSync(target, "// edited");
      current.listener("change", path.basename(target));
      await topology.whenIdle();
      assert.deepEqual(changes.splice(0), [{ kind: "compiler", path: member }]);
      if (streams) {
        fs.unlinkSync(member);
        fs.copyFileSync(second, member);
        await tell();
        assert.deepEqual(active(second), []);
        assert.deepEqual(active(member), []);

        const outside = path.join(base, "moved.ts");
        fs.renameSync(member, outside);
        fs.symlinkSync(outside, member);
        listings = 0;
        const gap = async () => {
          active(root)[0]!.listener("rename", null);
          await topology.whenIdle();
          assert.deepEqual(changes, []);
          assert.equal(listings, 0, "a listing could hide a lost watch");
        };
        await gap();
        const [moved] = active(outside);
        assert.ok(moved, "gap missed a link to the same owner");
        await gap();
        assert.deepEqual(active(outside), [moved]);
        fs.appendFileSync(outside, "// after gap");
        moved.listener("change", path.basename(outside));
        await topology.whenIdle();
        assert.deepEqual(changes.splice(0), [
          { kind: "compiler", path: member },
        ]);
        fs.unlinkSync(member);
        fs.renameSync(outside, member);
        await gap();
        assert.deepEqual(active(outside), []);
      }
    } finally {
      topology.close();
    }
  }
}
