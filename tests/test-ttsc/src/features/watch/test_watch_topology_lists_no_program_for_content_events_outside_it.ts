import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EditedOutsideProgram } from "../../../../../packages/ttsc/src/launcher/internal/watch/EditedOutsideProgram";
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
 * Verifies a content event of a path outside the Program lists no Program on
 * Windows and Linux, while an event that can move membership still lists
 * (samchon/ttsc#2015, samchon/ttsc#2018).
 *
 * Windows updates a file's last-access time when a process reads it, and the
 * watch hears that as `change`. One compiler reading the files a sibling
 * project's watch covered made that watch list its whole Program again, and in
 * a monorepo the listings fed each other for the whole first cycle. Windows and
 * Linux report appearance, removal and moves as `rename`; macOS FSEvents can
 * report a file copied in with an older birth time as `change`, so it keeps the
 * name rules and lists for each of these events.
 *
 * Each backend's rules are followed on every system.
 *
 * 1. Watch a project whose listing holds `src/main.ts` beside untracked
 *    `src/sibling.ts`, `src/types.d.ts` and `src/vendor.js`, and deliver
 *    `change` for each after reading it, including a `package.json` written
 *    before the listing started, for the member-holding `src` directory and for
 *    an unchanged member: assert no listing on Windows, one for the Linux
 *    directory, one per batch on macOS, and no report for the member.
 * 2. Write `late.json` and `src/package.json` after the listing, wait past the
 *    slack and apply a build's report: a read of `late.json` lists only on
 *    macOS, since in-place content selects no file (samchon/ttsc#2145), while a
 *    read of `src/package.json` lists, since the report keeps the listing's
 *    time rather than its own; a read of the root `package.json` lists only on
 *    macOS.
 * 3. Write `package.json` and deliver `change`, and deliver `rename` for the
 *    untracked source: assert each lists the Program again, and the
 *    `package.json` edit rebuilds although membership stayed, while on Windows
 *    an edit of a `package.json` above no member lists without a rebuild. Edit
 *    the member and deliver `change`: assert it is reported without a listing.
 * 4. On Windows and Linux, edit the untracked source while a build runs whose
 *    report then names it. Require a second update unless a matching file was
 *    observed before the build. Beyond the limit, require every file to count
 *    as edited (samchon/ttsc#2850, samchon/ttsc#3045).
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications; compiler listings counted through its supplied operation and reported input changes are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The supplied listing fixes membership independently of the files on disk; untracked source, declaration and script names are ones the compiler can read, so only the event kind, the platform and the file times separate a listing from none.
 * @evidence contracts/testing.md#distinguishing-cases The same untracked source lists on rename and not on change; a package.json read as the listing saw it lists nothing while one written after the listing lists, even once a later report applied, and an ordinary JSON file written then does not; a member's unchanged bytes report nothing while edited bytes report without a listing; a directory change splits Windows from Linux and macOS, and macOS keeps the name rules throughout; a package.json above a member rebuilds while one above none does not.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_lists_no_program_for_content_events_outside_it(): Promise<void> {
  await Promise.all((["win32", "linux", "darwin"] as const).map(run));

  // 4. Only a matching, readable member can settle a pre-build event.
  const edited = new EditedOutsideProgram(2);
  const observed = { owner: "1:2", content: "3:4:5", fingerprint: "" };
  const member = { ...observed, fingerprint: "read" };
  const later = Number.MAX_SAFE_INTEGER;
  edited.add("a", observed);
  edited.add("b");
  assert.equal(edited.has("a", later, member), false);
  assert.equal(edited.has("a", 0, member), true);
  assert.equal(edited.has("a", undefined, member), true);
  assert.equal(edited.has("a", later), true);
  assert.equal(edited.has("a", later, observed), true);
  assert.equal(edited.has("b", later, member), true);
  for (const changed of [{ owner: "1:7" }, { content: "3:6:5" }])
    assert.equal(edited.has("a", later, { ...member, ...changed }), true);
  edited.add("a");
  assert.equal(edited.has("a", later, member), true);
  edited.add("a", observed);
  assert.equal(edited.size, 2);
  assert.deepEqual(
    ["a", "b", "c"].map((key) => edited.has(key)),
    [true, true, false],
  );
  for (const key of ["c", "d"]) {
    edited.add(key);
    assert.equal(edited.size, 0, `${key} is past the limit`);
    assert.equal(edited.has("a", later, member), true, "overflow loses proof");
    assert.equal(edited.has("e"), true, "no other edit is ruled out");
  }
}

async function run(platform: "darwin" | "linux" | "win32"): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-content-outside-"),
  );
  const source = path.join(root, "src");
  const main = path.join(source, "main.ts");
  const sibling = path.join(source, "sibling.ts");
  const declaration = path.join(source, "types.d.ts");
  const script = path.join(source, "vendor.js");
  const manifest = path.join(root, "package.json");
  const late = path.join(root, "late.json");
  const lateManifest = path.join(source, "package.json");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(main, "export const a = 1;\n");
  fs.writeFileSync(sibling, "export const b = 1;\n");
  fs.writeFileSync(declaration, "declare const c: number;\n");
  fs.writeFileSync(script, "module.exports = 1;\n");
  fs.writeFileSync(manifest, JSON.stringify({ name: "fixture" }));
  // A manifest beside the Program rather than above a member.
  const unrelated = path.join(root, "tools", "package.json");
  fs.mkdirSync(path.dirname(unrelated));
  fs.writeFileSync(unrelated, JSON.stringify({ name: "tools" }));
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ files: ["src/main.ts"] }),
  );

  // Past the slack of the files' times (#2018).
  await waitPastFileTimeSlack(root);
  let listings = 0;
  const changes: WatchInputChange[] = [];
  const recorder = recordWatchers(watchDirectoryThroughFsWatch);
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
      onInputChange: (change) => changes.push(change),
      onTopologyChange: () => undefined,
    },
    recorder.openDirectoryWatch,
    recorder.openFileWatch,
    fs.readdirSync,
    () => {
      listings++;
      return [main];
    },
    undefined,
    undefined,
    undefined,
    undefined,
    { platform, streams: () => true },
  );
  const decided = async () => {
    await topology.whenIdle();
  };
  let counted = 0;
  const listed = (expected: number, message: string) => {
    assert.equal(listings - counted, expected, `${platform}: ${message}`);
    counted = listings;
  };
  const narrowed = platform !== "darwin";
  const read = (file: string) => {
    fs.readFileSync(file);
    deliverWatchEvent(recorder.watchers, file, "change");
  };
  try {
    topology.refresh(false);
    await topology.whenIdle();
    counted = listings;

    // 1. Content events outside the Program, as a read produces them.
    for (const file of [sibling, declaration, script, manifest]) read(file);
    await decided();
    listed(narrowed ? 0 : 1, "an untracked file's content lists nothing");
    deliverWatchEvent(recorder.watchers, source, "change");
    await decided();
    listed(
      platform === "win32" ? 0 : 1,
      "only the recursive Windows backend reports the directory's entries",
    );

    // A member's unchanged bytes. On macOS the name rules made the previous
    // package.json read rebuild; only this step's reports count.
    changes.length = 0;
    deliverWatchEvent(recorder.watchers, main, "change");
    await decided();
    listed(0, "a member's read lists nothing");
    assert.equal(
      changes.length,
      0,
      `and reports nothing: ${JSON.stringify(changes)}`,
    );

    // 2. A build's report keeps the time of the listing it replaced, which its
    // reads follow: a manifest written after that listing still lists.
    fs.writeFileSync(late, "{}");
    fs.writeFileSync(lateManifest, "{}");
    await waitPastFileTimeSlack(root);
    topology.refresh(true, [main]);
    await decided();
    listed(0, "a report lists nothing");
    read(late);
    await decided();
    listed(
      narrowed ? 0 : 1,
      "an ordinary .json's content selects nothing wherever creation is a rename",
    );
    read(lateManifest);
    await decided();
    listed(1, "a manifest written after the listing lists after a report");
    read(manifest);
    await decided();
    listed(
      narrowed ? 0 : 1,
      "a .json read as the listing saw it lists nothing",
    );

    // 3. Events that can move membership still list.
    changes.length = 0;
    fs.writeFileSync(manifest, JSON.stringify({ name: "fixture", types: "x" }));
    deliverWatchEvent(recorder.watchers, manifest, "change");
    await decided();
    listed(1, "package.json content lists");
    // Membership stayed, yet module formats and exports may have moved, so
    // the edit rebuilds as tsc's watch rebuilds for package.json files.
    assert.ok(
      changes.some(
        (change) =>
          change.kind === "compiler" &&
          "invalidate" in change &&
          change.invalidate === true &&
          "path" in change &&
          path.resolve(String(change.path)) === manifest,
      ),
      `the package.json edit rebuilds: ${JSON.stringify(changes)}`,
    );
    deliverWatchEvent(recorder.watchers, sibling, "rename");
    await decided();
    listed(1, "a source moved in lists");
    // Only the recursive Windows backend hears a directory holding no member.
    if (platform === "win32") {
      changes.length = 0;
      fs.writeFileSync(unrelated, JSON.stringify({ name: "tools", v: 2 }));
      deliverWatchEvent(recorder.watchers, unrelated, "change");
      await decided();
      listed(1, "an unrelated package.json lists");
      assert.ok(
        changes.every(
          (change) => !("invalidate" in change) || change.invalidate !== true,
        ),
        `a package.json above no member rebuilds nothing: ${JSON.stringify(changes)}`,
      );
    }

    // A member's edit is still reported, without a listing.
    fs.writeFileSync(main, "export const a = 2;\n");
    deliverWatchEvent(recorder.watchers, main, "change");
    await decided();
    listed(0, "a member's edit lists nothing");
    assert.ok(
      changes.some(
        (change) =>
          "path" in change && path.resolve(String(change.path)) === main,
      ),
      `the member's edit is reported: ${JSON.stringify(changes)}`,
    );

    // 4. The build that ran meanwhile read the sibling before its edit.
    if (narrowed) {
      const begun = Date.now() - 5_000;
      fs.writeFileSync(sibling, "export const b = 2;\n");
      deliverWatchEvent(recorder.watchers, sibling, "change");
      await decided();
      listed(0, "a sibling's edit lists nothing");
      changes.length = 0;
      topology.refresh(true, [main, sibling], undefined, begun, begun);
      await decided();
      assert.deepEqual(
        changes,
        [{ kind: "compiler", path: sibling }],
        `${platform}: an edit of a file the running build admitted rebuilds`,
      );
    }
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
