import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchMembershipAnswer } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchMembershipAnswer";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { crowdDirectory } from "../../internal/crowdDirectory";

/**
 * Verifies the end of registration covers the tree that stands there when a
 * membership answer is used, including an equal-sized replacement (#3449).
 *
 * 1. Replace an empty child while the host answers or add one as the watch
 *    opens. Check coverage before listing and even if the host fails.
 * 2. Deliver the first source under the replacement through its own watch.
 * 3. Change a candidate in place or remove one before the host answers. Its
 *    original question cannot stand. A failed or oversized reading needs one
 *    full listing and coverage of a child the bounded walk missed.
 *
 * @evidence contracts/testing.md#behavioral-verification The topology opens recorded watches on a real tree. The host or the registration operation changes the tree before the topology can use its first observation.
 * @evidence contracts/testing.md#independent-expectations The test chooses the replacement name and the time of the change. A per-directory backend can hear the later file only from its parent.
 * @evidence contracts/testing.md#distinguishing-cases Equal counts with different children, an edited or removed file, and a persistent read failure distinguish coverage and candidate validation. Synchronous and background listings must both start after registration.
 * @evidence contracts/testing.md#execution-ownership This source unit supplies the host, listing and watch operations. It starts no compiler, child process or native subscription.
 */
export async function test_watch_topology_rechecks_arrivals_during_registration(): Promise<void> {
  for (const scenario of [
    "same",
    "unknown",
    "failed",
    "synchronous",
    "rewrite",
    "remove",
    "unreadable",
    "oversized",
  ]) {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-watch-arrival-registration-"),
    );
    const src = path.join(root, "src");
    const main = path.join(src, "main.ts");
    const tree = path.join(src, "new");
    const old = path.join(tree, "A");
    const next = path.join(tree, "B");
    const seed = path.join(tree, "seed.ts");
    const tsconfig = path.join(root, "tsconfig.json");
    fs.mkdirSync(src);
    fs.writeFileSync(main, "export {};\n");
    fs.writeFileSync(
      tsconfig,
      JSON.stringify({ compilerOptions: { noEmit: true }, include: ["src"] }),
    );
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const view = crowdDirectory();
    const heard = () =>
      recorder.watchers.some(
        ({ active, location }) => active && location === next,
      );
    const registrations: boolean[] = [];
    const questions: string[][] = [];
    const failure = new Error("host unavailable");
    const errors: unknown[] = [];
    const list = () => {
      registrations.push(heard());
      return [main];
    };
    let unreadable = false;
    const topology = new WatchTopology(
      { cwd: root, projectRoot: root, tsconfig, files: [], emit: false },
      {
        onError: (_, error) => errors.push(error),
        onInputChange: () => undefined,
        onMembershipCandidates:
          scenario === "synchronous"
            ? undefined
            : async (files): Promise<WatchMembershipAnswer> => {
                questions.push([...files].sort());
                if (questions.length === 1) {
                  if (scenario === "rewrite")
                    fs.writeFileSync(seed, "export const value = 1;\n");
                  else if (scenario === "remove") fs.unlinkSync(seed);
                  else {
                    fs.rmdirSync(old);
                    fs.mkdirSync(next);
                    if (scenario === "failed") throw failure;
                    if (scenario === "unreadable") unreadable = true;
                    if (scenario === "oversized") {
                      const note = path.join(tree, "note.txt");
                      fs.writeFileSync(note, "");
                      view.add(note, 1_024);
                    }
                  }
                }
                return scenario === "unknown" ? "unknown" : "same";
              },
        onTopologyChange: () => undefined,
      },
      (location, recursive, listener) => {
        if (scenario === "synchronous" && location === tree) fs.mkdirSync(next);
        return recorder.openDirectoryWatch(location, recursive, listener);
      },
      recorder.openFileWatch,
      fs.readdirSync,
      list,
      undefined,
      {
        ...view.snapshots,
        readEntries: (directory) => {
          if (unreadable && directory === tree) throw new Error("unreadable");
          return view.readEntries(directory);
        },
      },
      async () => list(),
      undefined,
      { platform: "linux", streams: () => true },
    );
    try {
      topology.refresh(false);
      await topology.whenIdle();
      registrations.length = 0;
      fs.mkdirSync(tree);
      if (scenario !== "synchronous") fs.mkdirSync(old);
      fs.writeFileSync(seed, "export {};\n");
      const kept = path.join(tree, "kept.ts");
      if (scenario === "remove") fs.writeFileSync(kept, "export {};\n");
      deliverWatchEvent(recorder.watchers, tree, "rename");
      await topology.whenIdle();
      assert.deepEqual(errors, scenario === "failed" ? [failure] : []);
      if (scenario === "rewrite" || scenario === "remove") {
        assert.deepEqual(
          questions,
          scenario === "rewrite" ? [[seed], [seed]] : [[kept, seed], [kept]],
        );
        continue;
      }
      assert.ok(heard(), "missing replacement directory watch");
      if (scenario === "same") assert.deepEqual(questions, [[seed], [seed]]);
      assert.deepEqual(
        registrations,
        scenario === "same" || scenario === "failed" ? [] : [true],
      );
      const late = path.join(next, "late.ts");
      fs.writeFileSync(late, "export {};\n");
      deliverWatchEvent(recorder.watchers, late, "rename");
      await topology.whenIdle();
      if (scenario === "synchronous")
        assert.deepEqual(registrations, [true, true]);
      else assert.deepEqual(questions.at(-1), [late]);
    } finally {
      topology.close();
    }
  }
}
