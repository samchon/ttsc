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
 * 1. Refresh before a build over a project referencing a library, create an app
 *    source with no event, and apply the build's report naming it: assert one
 *    listing each before the report, the library alone listed again at it, no
 *    rebuild since the build compiled the source, the source's edit heard, and
 *    no listing at the next report.
 * 2. Apply reports adding a source in a directory nothing watched, and a source
 *    the referenced library gained: assert each rebuilds, except the first
 *    under the recursive Windows backend, whose watcher heard the directory.
 * 3. A refresh with no following build lists each project twice, as before.
 * 4. Refresh before a build that throws, then after another that throws: assert
 *    the first refresh after a throw lists both projects, and the second, with
 *    no registration waiting, lists nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes over two real projects with recorded watchers; listings counted through its supplied operation and reported input changes are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The fixture fixes which project a report covers (the root) and which file appeared without an event, so listing counts and the heard edit are authored from the issue's contract.
 * @evidence contracts/testing.md#distinguishing-cases A following report versus none separates one listing from two; the awaited report lists the referenced project while a later report lists nothing; a missing report falls back to listing both, and a throwing build lists only while a registration waits; the awaited report announces nothing unless a referenced project it does not cover moved or it adds a member no watcher heard, and the created source's edit is heard only if the report was applied.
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

  const open = (library: string[] = [shared]) => {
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
        return name === "lib" ? [...library] : [main];
      },
    );
    return { changes, listed, recorder, topology };
  };
  const settled = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await settleWatchEvents();
  };

  // 1. One listing per project before a reporting build; the build's report
  // answers a source created in a watched directory.
  const watch = open();
  try {
    watch.topology.refresh(false, undefined, "reportFollows");
    await settled();
    assert.deepEqual(watch.listed.sort(), ["app", "lib"]);
    watch.listed.length = 0;

    // A source created before the build read the directories, without an
    // event, reaches the watch through the build's report.
    const created = write("app/src/created.ts", "export const created = 1;\n");
    watch.topology.refresh(true, [main, created]);
    await settled();
    assert.deepEqual(
      watch.listed,
      ["lib"],
      "the report answers the app; the library lists as it would have",
    );
    // The build compiled the created source itself, so its report starts no
    // rebuild; the source's next edit does.
    assert.equal(
      watch.changes.length,
      0,
      `the build's own report starts no rebuild: ${JSON.stringify(watch.changes)}`,
    );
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

    // Later reports list nothing.
    watch.topology.refresh(true, [main, created]);
    await settled();
    assert.deepEqual(watch.listed, []);
    fs.rmSync(created);
  } finally {
    watch.topology.close();
  }

  // 2. A member no watcher heard was not the build's own: an edit after the
  // build read it reached nothing, so its report rebuilds. A referenced
  // project the report does not cover lists anew, and a source it gained was
  // never compiled by that build.
  const rebuilds = (changes: WatchInputChange[]) =>
    changes.some(
      (change) =>
        change.kind === "compiler" &&
        "invalidate" in change &&
        change.invalidate === true,
    );
  const unwatched = open();
  try {
    unwatched.topology.refresh(false, undefined, "reportFollows");
    await settled();
    const nested = write(
      "app/src/nested/nested.ts",
      "export const nested = 1;\n",
    );
    unwatched.changes.length = 0;
    unwatched.topology.refresh(true, [main, nested]);
    await settled();
    assert.equal(
      rebuilds(unwatched.changes),
      process.platform !== "win32",
      `a member in an unwatched directory rebuilds unless a recursive watcher heard it: ${JSON.stringify(unwatched.changes)}`,
    );
    fs.rmSync(path.dirname(nested), { recursive: true });
  } finally {
    unwatched.topology.close();
  }
  const library = [shared];
  const referenced = open(library);
  try {
    referenced.topology.refresh(false, undefined, "reportFollows");
    await settled();
    const gained = write("lib/src/gained.ts", "export const gained = 1;\n");
    library.push(gained);
    referenced.changes.length = 0;
    referenced.topology.refresh(true, [main]);
    await settled();
    assert.ok(
      rebuilds(referenced.changes),
      `a referenced project's new source rebuilds: ${JSON.stringify(referenced.changes)}`,
    );
    fs.rmSync(gained);
  } finally {
    referenced.topology.close();
  }

  // 3. Without a following build the registration lists again.
  const plain = open();
  try {
    plain.topology.refresh(false);
    await settled();
    assert.deepEqual(plain.listed.sort(), ["app", "app", "lib", "lib"]);
  } finally {
    plain.topology.close();
  }

  // 4. A build that throws reports nothing, so the refresh after it lists
  // while the registration waits; later throwing builds leave the next
  // build's report to re-resolve.
  const failed = open();
  try {
    failed.topology.refresh(false, undefined, "reportFollows");
    await settled();
    failed.listed.length = 0;
    failed.topology.refresh(true, undefined, "reportFailed");
    await settled();
    assert.deepEqual(failed.listed.sort(), ["app", "lib"]);
    failed.listed.length = 0;
    failed.topology.refresh(true, undefined, "reportFailed");
    await settled();
    assert.deepEqual(failed.listed, []);
  } finally {
    failed.topology.close();
  }
}
