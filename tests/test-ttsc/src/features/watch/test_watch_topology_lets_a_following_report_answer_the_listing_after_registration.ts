import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
  settleWatchEvents,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a refresh a reporting build follows lists each project once, and
 * that the build's report still re-resolves what the registration window can
 * hide (samchon/ttsc#2016).
 *
 * After registering its watchers, a topology listed the whole Program a second
 * time, so that a file created between the listing and the registration was not
 * stranded. The build that starts right after the refresh reads every directory
 * after the registration, so its report answers the same question. In a
 * monorepo the second listing cost one more compiler run per project at
 * startup.
 *
 * 1. Refresh before a build over a project referencing a library: assert one
 *    listing each, and none more once registration reconciliation ran.
 * 2. Create an app source with no event, and apply the build's report naming it:
 *    assert the library is listed again, the app is not, and an edit of the
 *    created source is heard.
 * 3. Apply the next report, then refresh as a failed build would: assert no
 *    listing either time. Then an untracked source's content event lists, since
 *    the failed build may have imported it, and once that listing confirmed the
 *    membership, the next one lists only on macOS. On Windows and Linux that
 *    one was skipped by its kind, so the next thrown build lists once, and the
 *    one after lists nothing.
 * 4. A refresh with no following build lists each project twice, as before.
 * 5. Refresh before a build that reports nothing: assert the failed build's
 *    refresh lists both projects, and a second failure lists nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes over two real projects with recorded watchers; listings counted through its supplied operation and reported input changes are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The fixture fixes which project a report covers (the root) and which file appeared without an event, so listing counts and the heard edit are authored from the issue's contract.
 * @evidence contracts/testing.md#distinguishing-cases A following report versus none separates one listing from two; the awaited report lists the referenced project while a later report lists nothing; a missing report falls back to listing both once, while a failure with nothing awaited lists nothing but restores the name rules until the next listing, and lists once when an event was skipped by its kind; the created source's edit, counted after the report's own announcement, is heard only if the report was applied.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_lets_a_following_report_answer_the_listing_after_registration(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-report-follows-"),
  );
  const write = (name: string, text: string) => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const main = write("app/src/main.ts", "export const main = 1;\n");
  const shared = write("lib/src/shared.ts", "export const shared = 1;\n");
  write(
    "lib/tsconfig.json",
    JSON.stringify({ compilerOptions: { composite: true, noEmit: true } }),
  );
  const config = write(
    "app/tsconfig.json",
    JSON.stringify({
      compilerOptions: { noEmit: true },
      references: [{ path: "../lib" }],
    }),
  );

  const open = () => {
    const listed: string[] = [];
    const changes: WatchInputChange[] = [];
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      {
        cwd: path.dirname(config),
        emit: false,
        files: [],
        projectRoot: path.dirname(config),
        tsconfig: config,
      },
      {
        onError: (_location, error) => {
          throw error;
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      (project) => {
        const name = path.basename(path.dirname(project.path));
        listed.push(name);
        return name === "lib" ? [shared] : [main];
      },
    );
    return { changes, listed, recorder, topology };
  };
  const settled = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await settleWatchEvents();
  };

  // 1. One listing per project before a reporting build.
  const watch = open();
  try {
    watch.topology.refresh(false, undefined, "reportFollows");
    await settled();
    assert.deepEqual(watch.listed.sort(), ["app", "lib"]);
    watch.listed.length = 0;

    // 2. A source created before the build read the directories, without an
    // event, reaches the watch through the build's report.
    const created = write("app/src/created.ts", "export const created = 1;\n");
    watch.topology.refresh(true, [main, created]);
    await settled();
    assert.deepEqual(
      watch.listed,
      ["lib"],
      "the report answers the app; the library lists as it would have",
    );
    // Applying the report already announced the new member; only the edit
    // may report it now.
    watch.changes.length = 0;
    fs.appendFileSync(created, "export const more = 1;\n");
    deliverWatchEvent(watch.recorder.watchers, created, "change");
    await settled();
    assert.ok(
      watch.changes.some(
        (change) =>
          "path" in change &&
          change.path === created &&
          (!("invalidate" in change) || change.invalidate !== true),
      ),
      `the created source's edit is heard: ${JSON.stringify(watch.changes)}`,
    );
    watch.listed.length = 0;

    // 3. Later reports list nothing, and nothing waits for one any more.
    watch.topology.refresh(true, [main, created]);
    await settled();
    assert.deepEqual(watch.listed, []);
    watch.topology.refresh(true, undefined, "awaitedOnly");
    await settled();
    assert.deepEqual(
      watch.listed,
      [],
      "a failed build after the report lists nothing",
    );

    // The failed build may have imported a file this watch does not track, so
    // an untracked source's content event lists until a listing confirms the
    // membership; after that, Windows and Linux judge it by its kind again.
    const untracked = write("app/src/untracked.ts", "export const u = 1;\n");
    watch.listed.length = 0;
    deliverWatchEvent(watch.recorder.watchers, untracked, "change");
    await settled();
    assert.deepEqual(
      watch.listed.sort(),
      ["app", "lib"],
      "an untracked source lists while the membership is unconfirmed",
    );
    watch.listed.length = 0;
    fs.appendFileSync(untracked, "export const v = 1;\n");
    deliverWatchEvent(watch.recorder.watchers, untracked, "change");
    await settled();
    assert.deepEqual(
      watch.listed.sort(),
      process.platform === "win32" || process.platform === "linux"
        ? []
        : ["app", "lib"],
      "a confirmed membership judges the event by its kind",
    );
    // That event was skipped by its kind on Windows and Linux; a build that
    // throws next may have imported the file, so its refresh lists once.
    watch.listed.length = 0;
    watch.topology.refresh(true, undefined, "awaitedOnly");
    await settled();
    assert.deepEqual(
      watch.listed.sort(),
      process.platform === "win32" || process.platform === "linux"
        ? ["app", "lib"]
        : [],
      "a thrown build after a skipped event lists once",
    );
    watch.listed.length = 0;
    watch.topology.refresh(true, undefined, "awaitedOnly");
    await settled();
    assert.deepEqual(watch.listed, [], "and not again");
    fs.rmSync(untracked);
    fs.rmSync(created);
  } finally {
    watch.topology.close();
  }

  // 4. Without a following build the registration lists again.
  const plain = open();
  try {
    plain.topology.refresh(false);
    await settled();
    assert.deepEqual(plain.listed.sort(), ["app", "app", "lib", "lib"]);
  } finally {
    plain.topology.close();
  }

  // 5. A build that reports nothing leaves the listing to the next refresh.
  const failed = open();
  try {
    failed.topology.refresh(false, undefined, "reportFollows");
    await settled();
    failed.listed.length = 0;
    failed.topology.refresh(true, undefined, "awaitedOnly");
    await settled();
    assert.deepEqual(failed.listed.sort(), ["app", "lib"]);
    failed.listed.length = 0;
    failed.topology.refresh(true, undefined, "awaitedOnly");
    await settled();
    assert.deepEqual(failed.listed, [], "a second failure lists nothing");
  } finally {
    failed.topology.close();
  }
}
