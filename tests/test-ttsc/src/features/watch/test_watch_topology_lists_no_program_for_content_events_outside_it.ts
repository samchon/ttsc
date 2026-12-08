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
 * Verifies a content event of a path outside the Program lists no Program,
 * while an event that can move membership still lists (samchon/ttsc#2015).
 *
 * Windows updates a file's last-access time when a process reads it, and the
 * watch hears that as `change`. One compiler reading the files a sibling
 * project's watch covered made that watch list its whole Program again, and in
 * a monorepo the listings fed each other for the whole first cycle. Every
 * backend reports appearance, removal and moves as `rename`.
 *
 * 1. Watch a project whose listing holds `src/main.ts` beside untracked
 *    `src/sibling.ts`, `src/types.d.ts` and `src/vendor.js`.
 * 2. Deliver `change` for each untracked file after reading it, including a
 *    `package.json` written before the listing started (#2018), and for the
 *    member-holding `src` directory: assert no listing on a recursive backend
 *    (one listing for the directory on a per-directory backend).
 * 3. Deliver `change` for an unchanged member: assert no listing and no report.
 *    Apply a build's report and read `package.json` again: assert no listing.
 * 4. Write `package.json` and deliver `change`, and deliver `rename` for the
 *    untracked source: assert each lists the Program again.
 * 5. Edit the member and deliver `change`: assert it is reported without a
 *    listing.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual WatchTopology decides recorded notifications; compiler listings counted through its supplied operation and reported input changes are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The supplied listing fixes membership independently of the files on disk; untracked source, declaration and script names are ones the compiler can read, so only the event kind separates a listing from none.
 * @evidence contracts/testing.md#distinguishing-cases The same untracked source lists on rename and not on change; a package.json read as the listing saw it lists nothing while the same file written after the listing lists, and source content lists in neither case; a member's unchanged bytes report nothing while edited bytes report without a listing; a directory change splits recursive from per-directory backends.
 * @evidence contracts/testing.md#execution-ownership This source unit owns its temporary project and recorded watchers; the compiler-input operation is supplied, so no compiler or OS subscription starts.
 */
export async function test_watch_topology_lists_no_program_for_content_events_outside_it(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-content-outside-"),
  );
  const source = path.join(root, "src");
  const main = path.join(source, "main.ts");
  const sibling = path.join(source, "sibling.ts");
  const declaration = path.join(source, "types.d.ts");
  const script = path.join(source, "vendor.js");
  const manifest = path.join(root, "package.json");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(main, "export const a = 1;\n");
  fs.writeFileSync(sibling, "export const b = 1;\n");
  fs.writeFileSync(declaration, "declare const c: number;\n");
  fs.writeFileSync(script, "module.exports = 1;\n");
  fs.writeFileSync(manifest, JSON.stringify({ name: "fixture" }));
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ files: ["src/main.ts"] }),
  );

  // A file last written more than the file-time slack before the listing
  // started was read by it as it is (#2018).
  await new Promise<void>((resolve) => setTimeout(resolve, 2_500));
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
  );
  const decided = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await settleWatchEvents();
  };
  const recursive =
    process.platform === "win32" || process.platform === "darwin";
  try {
    topology.refresh(false);
    await settleWatchEvents();
    const listed = listings;

    // 2. Content events outside the Program, as a read produces them.
    for (const file of [sibling, declaration, script, manifest]) {
      fs.readFileSync(file);
      deliverWatchEvent(recorder.watchers, file, "change");
    }
    await decided();
    assert.equal(listings, listed, "an untracked file's content lists nothing");
    deliverWatchEvent(recorder.watchers, source, "change");
    await decided();
    assert.equal(
      listings,
      recursive ? listed : listed + 1,
      recursive
        ? "a recursive backend reports the directory's entries itself"
        : "a per-directory backend lists for a directory event",
    );
    const afterDirectory = listings;

    // 3. A member's unchanged bytes.
    deliverWatchEvent(recorder.watchers, main, "change");
    await decided();
    assert.equal(listings, afterDirectory, "a member's read lists nothing");
    assert.equal(
      changes.length,
      0,
      `and reports nothing: ${JSON.stringify(changes)}`,
    );

    // A build's report keeps the time of the listing it replaced, which its
    // reads follow, so a read after the report still lists nothing (#2018).
    topology.refresh(true, [main]);
    await decided();
    assert.equal(listings, afterDirectory, "a report lists nothing");
    fs.readFileSync(manifest);
    deliverWatchEvent(recorder.watchers, manifest, "change");
    await decided();
    assert.equal(
      listings,
      afterDirectory,
      "a read after a report lists nothing",
    );

    // 4. Events that can move membership still list.
    fs.writeFileSync(manifest, JSON.stringify({ name: "fixture", types: "x" }));
    deliverWatchEvent(recorder.watchers, manifest, "change");
    await decided();
    assert.equal(listings, afterDirectory + 1, "package.json content lists");
    deliverWatchEvent(recorder.watchers, sibling, "rename");
    await decided();
    assert.equal(listings, afterDirectory + 2, "a source moved in lists");

    // 5. A member's edit is still reported, without a listing.
    fs.writeFileSync(main, "export const a = 2;\n");
    deliverWatchEvent(recorder.watchers, main, "change");
    await decided();
    assert.equal(listings, afterDirectory + 2, "a member's edit lists nothing");
    assert.ok(
      changes.some(
        (change) =>
          "path" in change && path.resolve(String(change.path)) === main,
      ),
      `the member's edit is reported: ${JSON.stringify(changes)}`,
    );
  } finally {
    topology.close();
  }
  assert.ok(recorder.watchers.every((watcher) => !watcher.active));
}
