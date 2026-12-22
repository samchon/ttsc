import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { changedBeforeRead } from "../../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch a reporting build follows lists only what no report answers,
 * and still re-resolves what the registration window can hide
 * (samchon/ttsc#2016).
 *
 * The root project was listed before the first build and every project again
 * after registration, so that a file created between the listing and the
 * registration was not stranded. The build that follows reads every directory
 * itself and reports its Program, as tsc's watch reads its first Program, and
 * an entry the registration window hid is still on disk, so the registered
 * directories are inspected for one instead. In a monorepo each listing cost
 * one more compiler run per project.
 *
 * 1. Start a project referencing a library before a build, create an app source
 *    with no event, and apply the build's report, begun after every write:
 *    assert only the library listed, nothing listed at the report or the next,
 *    no rebuild, and the created source's edit heard.
 * 2. Apply the same report as begun before the created source's write, and a later
 *    report adding a source in a new directory, begun before or after its write
 *    while the last notification always lies before it (#2305): assert the
 *    first rebuilds as an edit of the created source without reloading the
 *    Program, and the later one only when begun before, except under the
 *    recursive Windows backend, whose watcher heard it.
 * 3. Create a library source between its listing and the registration, with a
 *    report awaited or no build following: assert the inspection lists both
 *    projects again, rebuilding for the report, and that each project lists
 *    once when nothing appeared there.
 * 4. Let the first build throw, then another, or complete without a report, or
 *    edit the root's member while the first runs before it throws: assert the
 *    first refresh after it lists both projects and rebuilds only for that
 *    member, as its edit, and the second throw, with nothing waiting, lists
 *    nothing.
 * 5. Create a source while the first build runs, then fail that build and the
 *    listing after it, twice, and edit a source below the root: assert the
 *    creation waits, starts one build after the first failure and none after
 *    the second, and the edit starts one (samchon/ttsc#2304).
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology refreshes over two real projects with recorded watchers; listings counted through its supplied operation and reported input changes are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The fixture fixes which project a report covers (the root), when each build began relative to each write, and which file appeared without an event, so listing counts, rebuilds and the heard edit are authored from the issue's contract.
 * @evidence contracts/testing.md#distinguishing-cases A report begun after a write versus before it separates no rebuild from a rebuild; a registration window with versus without a new entry separates a kept listing from a second one; a missing report falls back to listing, and a throwing build lists only while something waits for a report, its first listing a baseline that rebuilds nothing, as is the first listing after a build that completed without a report; the created source's edit is heard only if the report was applied.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary projects and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_lets_a_following_report_answer_the_listing_after_registration(): Promise<void> {
  for (const platform of ["win32", "linux", "darwin"] as const)
    await run(platform);
}

async function run(platform: "darwin" | "linux" | "win32"): Promise<void> {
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
  // A build begun after every write so far, or before the next one: the file
  // times are compared against it with two seconds of slack.
  const after = () => Date.now() + 5_000;
  const before = () => Date.now() - 5_000;

  /** The topology of the running step; each step closes its own. */
  let current: WatchTopology | undefined;
  const open = (
    options: {
      library?: string[];
      /** Runs once after the library's next listing answered. */
      afterLibraryListing?: () => void;
      /** Ask a resident host about paths, as the launcher's watch does. */
      resident?: boolean;
    } = {},
  ) => {
    const compiler: { failure?: Error } = {};
    const library = options.library ?? [shared];
    let afterLibraryListing = options.afterLibraryListing;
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
        ...(options.resident === true
          ? { onMembershipCandidates: async () => "unknown" as const }
          : {}),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      (project) => {
        if (compiler.failure !== undefined) throw compiler.failure;
        const name = path.basename(path.dirname(project.path));
        listed.push(name);
        if (name !== "lib") return [main];
        const answer = [...library];
        afterLibraryListing?.();
        afterLibraryListing = undefined;
        return answer;
      },
      undefined,
      undefined,
      undefined,
      undefined,
      { platform, streams: () => true },
    );
    current = topology;
    return { changes, compiler, library, listed, recorder, topology };
  };
  const settled = async () => {
    await current?.whenIdle();
  };
  const rebuilds = (changes: WatchInputChange[]) =>
    changes.some(
      (change) =>
        change.kind === "compiler" &&
        "invalidate" in change &&
        change.invalidate === true,
    );
  // A member the build read before an edit it never heard rebuilds as that
  // member's edit: the membership is the build's own, so the Program stays.
  const edited = (changes: WatchInputChange[], file: string) =>
    !rebuilds(changes) &&
    changes.some(
      (change) =>
        change.kind === "compiler" &&
        "path" in change &&
        change.path === file &&
        change.invalidate !== true,
    );

  // 1. The build's report answers the root project's first membership, and a
  // library nothing new reached keeps its listing.
  const watch = open();
  try {
    watch.topology.refresh(false, undefined, "reportFollows");
    await settled();
    assert.deepEqual(
      watch.listed,
      ["lib"],
      "the app's first membership waits for the report",
    );
    watch.listed.length = 0;

    // A source created before the build read the directories, without an
    // event, reaches the watch through the build's report.
    const created = write("app/src/created.ts", "export const created = 1;\n");
    watch.topology.refresh(true, [main, created], undefined, after());
    await settled();
    assert.deepEqual(watch.listed, [], "the report lists no project");
    // The build compiled the created source itself, so its report starts no
    // rebuild; the source's next edit does. The emptiness is compared by
    // length: the list keeps growing, so it must not be narrowed to empty.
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
    watch.topology.refresh(true, [main, created], undefined, after());
    await settled();
    assert.deepEqual(watch.listed, []);
    fs.rmSync(created);
  } finally {
    watch.topology.close();
  }

  // 2. A member that changed after its build began was perhaps read before
  // the change, so it rebuilds unless a watcher heard its directory.
  const late = open();
  try {
    late.topology.refresh(false, undefined, "reportFollows");
    await settled();
    const begun = before();
    const created = write("app/src/created.ts", "export const created = 1;\n");
    late.topology.refresh(true, [main, created], undefined, begun);
    await settled();
    assert.ok(
      edited(late.changes, created),
      `a first report's member written after its build began rebuilds as its edit: ${JSON.stringify(late.changes)}`,
    );
    late.changes.length = 0;

    const nested = write(
      "app/src/nested/nested.ts",
      "export const nested = 1;\n",
    );
    // The last notification can lie long before the build, whose own start
    // alone tells that it read the member as it is (#2305).
    late.topology.refresh(
      true,
      [main, created, nested],
      undefined,
      before(),
      after(),
    );
    await settled();
    assert.equal(
      late.changes.length,
      0,
      `a member written before its build began needs no rebuild: ${JSON.stringify(late.changes)}`,
    );
    const deeper = write(
      "app/src/nested/deeper/deeper.ts",
      "export const deeper = 1;\n",
    );
    late.topology.refresh(
      true,
      [main, created, nested, deeper],
      undefined,
      before(),
      before(),
    );
    await settled();
    assert.equal(
      edited(late.changes, deeper),
      platform !== "win32",
      `a member written after its build began, in a directory nothing watched, rebuilds as its edit unless a recursive watcher heard it: ${JSON.stringify(late.changes)}`,
    );
    assert.ok(
      !rebuilds(late.changes),
      `an edited member keeps the Program: ${JSON.stringify(late.changes)}`,
    );
    fs.rmSync(created);
    fs.rmSync(path.dirname(nested), { recursive: true });
  } finally {
    late.topology.close();
  }

  // 3. A library source created between the library's listing and the
  // registration announced itself to nothing. The registration's inspection
  // waits for the report, which names the app's members, then finds it and
  // lists again.
  let gained: string | undefined;
  const referenced = open({
    afterLibraryListing: () => {
      gained = write("lib/src/gained.ts", "export const gained = 1;\n");
    },
  });
  try {
    referenced.topology.refresh(false, undefined, "reportFollows");
    await settled();
    referenced.library.push(gained!);
    referenced.listed.length = 0;
    referenced.topology.refresh(true, [main], undefined, after());
    await settled();
    assert.deepEqual(referenced.listed.sort(), ["app", "lib"]);
    assert.ok(
      rebuilds(referenced.changes),
      `a referenced project's hidden source rebuilds: ${JSON.stringify(referenced.changes)}`,
    );
    fs.rmSync(gained!);
  } finally {
    referenced.topology.close();
  }

  // Without a following build the registration lists again only when its
  // directories hold an entry no listing read.
  const plain = open();
  try {
    plain.topology.refresh(false);
    await settled();
    assert.deepEqual(plain.listed.sort(), ["app", "lib"]);
  } finally {
    plain.topology.close();
  }
  let hidden: string | undefined;
  const window = open({
    afterLibraryListing: () => {
      hidden = write("lib/src/hidden.ts", "export const hidden = 1;\n");
    },
  });
  try {
    window.topology.refresh(false);
    await settled();
    assert.deepEqual(window.listed.sort(), ["app", "app", "lib", "lib"]);
    fs.rmSync(hidden!);
  } finally {
    window.topology.close();
  }

  // 4. A build that throws reports nothing, so the refresh after it lists
  // while anything waits for a report; later throwing builds leave the next
  // build's report to re-resolve. A listing takes a member written just before
  // its refresh for an edit, so the member has to be older than that first.
  while (!changedBeforeRead(fs.statSync(main).ctimeMs, Date.now()))
    await new Promise((resolve) => setTimeout(resolve, 10));
  const failed = open();
  try {
    failed.topology.refresh(false, undefined, "reportFollows");
    await settled();
    failed.listed.length = 0;
    failed.topology.refresh(true, undefined, "reportFailed");
    await settled();
    assert.deepEqual(failed.listed.sort(), ["app", "lib"]);
    // The root project's first membership is the baseline the startup
    // listing was; the next build reads whatever the thrown one missed.
    assert.deepEqual(
      failed.changes,
      [],
      `a first listing after a throw rebuilds nothing: ${JSON.stringify(failed.changes)}`,
    );
    failed.listed.length = 0;
    failed.topology.refresh(true, undefined, "reportFailed");
    await settled();
    assert.deepEqual(failed.listed, []);
  } finally {
    failed.topology.close();
  }

  // A build that completes without a report, such as one whose plugin failed
  // to prepare, read the directories as a thrown one did: its listing is the
  // root's baseline, and no build follows until an input changes.
  const unreported = open();
  try {
    unreported.topology.refresh(false, undefined, "reportFollows");
    await settled();
    unreported.listed.length = 0;
    unreported.topology.refresh(true);
    await settled();
    assert.deepEqual(unreported.listed.sort(), ["app", "lib"]);
    assert.deepEqual(
      unreported.changes,
      [],
      `a first listing after an unreported build rebuilds nothing: ${JSON.stringify(unreported.changes)}`,
    );
  } finally {
    unreported.topology.close();
  }

  // An edit saved while the first build ran waited with the root, and the
  // build threw: the first listing rebuilds for that member alone.
  const saving = open();
  try {
    saving.topology.refresh(false, undefined, "reportFollows");
    await settled();
    fs.appendFileSync(main, "export const saved = 1;\n");
    saving.topology.refresh(true, undefined, "reportFailed");
    await settled();
    assert.deepEqual(
      saving.changes,
      [{ kind: "compiler", path: main }],
      `a member edited during the thrown build rebuilds as its edit: ${JSON.stringify(saving.changes)}`,
    );
  } finally {
    saving.topology.close();
  }

  // 5. The build and the listing after it both fail, so no report is coming:
  // what the watch heard, or hears next, starts the build that may succeed.
  const broken = open({ resident: true });
  try {
    broken.topology.refresh(false, undefined, "reportFollows");
    await settled();
    const during = write("app/during.ts", "export const during = 1;\n");
    deliverWatchEvent(broken.recorder.watchers, during, "rename");
    await settled();
    assert.equal(
      broken.changes.length,
      0,
      `an event waits for the expected report: ${JSON.stringify(broken.changes)}`,
    );
    broken.compiler.failure = new Error("no compiler");
    const fail = (): WatchInputChange[] => {
      assert.throws(
        () => broken.topology.refresh(true, undefined, "reportFailed"),
        /no compiler/,
      );
      return broken.changes.splice(0);
    };
    assert.deepEqual(
      fail(),
      [{ invalidate: true, kind: "compiler" }],
      "what the failed build may have missed starts another",
    );
    assert.deepEqual(fail(), [], "the same state starts no third build");
    fs.appendFileSync(main, "export const repaired = 1;\n");
    deliverWatchEvent(broken.recorder.watchers, main, "change");
    await settled();
    assert.deepEqual(
      broken.changes,
      [{ invalidate: true, kind: "compiler", path: main }],
      "an edit below the root is heard without any listing",
    );
    fs.rmSync(during);
  } finally {
    broken.topology.close();
  }
}
