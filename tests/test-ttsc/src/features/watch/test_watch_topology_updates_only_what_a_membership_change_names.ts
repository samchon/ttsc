import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";
import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies a build's report that adds or drops one file, and an atomic save,
 * look at that file and its directory alone (samchon/ttsc#2149,
 * samchon/ttsc#2150).
 *
 * One moved member resolved every member's key again, asking each Program
 * directory for its case policy, and one opened watcher compared the metadata
 * of every tracked file.
 *
 * 1. With Programs of 20 and of 400 files, ten to a directory, report one file
 *    more in a held directory, one less, and one in a new directory outside the
 *    project; then replace a member by a rename. The directories asked and the
 *    tracked files whose metadata is read are equal at both sizes, and the
 *    replacement reads that of its member alone. No step lists the Program.
 * 2. Afterwards edit the added member, a member that was there all along and one
 *    in the new directory: each is reported once. The dropped one is not.
 * 3. Create a file that the host cannot place: the Program is listed.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology applies reports and decides recorded notifications over real files; its case queries and metadata reads are observed through supplied operations that forward to the native ones.
 * @evidence contracts/testing.md#independent-expectations The test moves one file at a time, so the cost of a step may not depend on the files it leaves alone, and the edited file alone is to be reported.
 * @evidence contracts/testing.md#distinguishing-cases The two Programs differ only in size; an addition to a held directory, a removal, an addition in a new directory and an atomic save are separate steps. Each of the three counters has a step in which it must move.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_updates_only_what_a_membership_change_names(): Promise<void> {
  const [small, large] = [await measure(20), await measure(400)];
  assert.deepEqual(large, small, "the cost follows the moved file");
  for (const step of ["add to a held directory", "drop"])
    assert.deepEqual(large[step]!.directories, [], `${step} asks no directory`);
  assert.deepEqual(large["add in a new directory"]!.directories, ["lib"]);
  assert.deepEqual(large["atomic save"]!.metadata, ["app/src/part0/file3.ts"]);
}

type Cost = { directories: string[]; metadata: string[] };

async function measure(size: number): Promise<Record<string, Cost>> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-membership-cost-"),
  );
  const project = path.join(root, "app");
  const write = (...names: string[]): string => {
    const file = path.join(root, ...names);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export const value = 1;\n");
    return file;
  };
  let members = Array.from({ length: size }, (_, index) =>
    write("app", "src", `part${Math.floor(index / 10)}`, `file${index}.ts`),
  );
  const tsconfig = path.join(project, "tsconfig.json");
  fs.writeFileSync(
    tsconfig,
    JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
  );

  let listings = 0;
  let answer: "same" | "unknown" = "same";
  const asked = new Set<string>();
  const examined = new Set<string>();
  const name = (location: string): string =>
    path.relative(root, location).replaceAll("\\", "/");
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
  const topology = new WatchTopology(
    { cwd: project, files: [], projectRoot: project, tsconfig },
    {
      onError: (_location, error) => {
        throw error;
      },
      onInputChange: (change) => changes.push(change),
      onMembershipCandidates: async () => answer,
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => members,
    () => {
      const observe = createCaseSensitivityObservations();
      return (directory) => {
        asked.add(name(directory));
        return observe(directory);
      };
    },
    {
      ...WatchFileSnapshot,
      read: (location) => {
        examined.add(name(location));
        return WatchFileSnapshot.read(location);
      },
      stat: (location) => {
        examined.add(name(location));
        return WatchFileSnapshot.stat(location);
      },
    },
    async () => {
      listings++;
      return members;
    },
  );
  const costs: Record<string, Cost> = {};
  const measured = async (step: string, act: () => void): Promise<void> => {
    asked.clear();
    examined.clear();
    act();
    await topology.whenIdle();
    assert.equal(listings, 0, `${step} lists nothing`);
    costs[step] = {
      directories: [...asked].sort(),
      metadata: [...examined].sort(),
    };
  };
  const report = (files: string[]): void => {
    members = files;
    topology.refresh(true, members, undefined, Date.now());
  };
  // Past the slack of the files' times (#2018), so the first registration
  // does not take the fixture for files its read never saw.
  await waitPastFileTimeSlack(root);
  try {
    topology.refresh(false, members, undefined, Date.now());
    await topology.whenIdle();

    // 1. One file each.
    const added = write("app", "src", "part1", "added.ts");
    await measured("add to a held directory", () =>
      report([...members, added]),
    );
    const dropped = members[5]!;
    await measured("drop", () =>
      report(members.filter((file) => file !== dropped)),
    );
    const outside = write("lib", "outside.ts");
    await measured("add in a new directory", () =>
      report([...members, outside]),
    );
    const saved = members[3]!;
    const staged = write("app", "staged.tmp");
    fs.renameSync(staged, saved);
    await measured("atomic save", () =>
      deliverWatchEvent(recorder.watchers, saved, "rename"),
    );

    // 2. The topology it arrived at.
    for (const [file, reported] of [
      [added, 1],
      [members[7]!, 1],
      [outside, 1],
      [dropped, 0],
    ] as const) {
      changes.length = 0;
      fs.writeFileSync(file, "export const value = 22;\n");
      deliverWatchEvent(recorder.watchers, file, "change");
      await topology.whenIdle();
      assert.deepEqual(
        changes,
        reported === 0 ? [] : [{ kind: "compiler", path: file }],
        `${name(file)} is ${reported === 0 ? "no" : "a"} member`,
      );
    }

    // 3. A file that the host cannot place.
    answer = "unknown";
    listings = 0;
    const unplaced = write("app", "src", "part0", "unplaced.ts");
    members = [...members, unplaced];
    deliverWatchEvent(recorder.watchers, unplaced, "rename");
    await topology.whenIdle();
    assert.notEqual(listings, 0, "only a listing can place it");
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
  return costs;
}
