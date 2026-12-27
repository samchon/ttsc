import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { MemberLinkWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/MemberLinkWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies a scope cannot start another scope walk (samchon/ttsc#3560).
 *
 * 1. Place two links back to node_modules beside an ordinary scope with a
 *    nested @ entry and a linked member.
 * 2. Count listings, then repeat the report. The member link still receives
 *    its own events.
 *
 * @evidence contracts/testing.md#behavioral-verification The real member owner follows native directory links through a counted directory reader.
 * @evidence contracts/testing.md#independent-expectations Only node_modules and its three direct scopes can contain package entries.
 * @evidence contracts/testing.md#distinguishing-cases Both a real nested directory and two cycles could expand the walk. A normal scoped link must still be followed.
 * @evidence contracts/testing.md#execution-ownership One temporary workspace uses an in-process topology and no native watchers.
 */
export function test_member_link_watch_stops_at_package_depth(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-scopes-"));
  const holder = path.join(root, "node_modules");
  const scope = path.join(holder, "@scope");
  const store = path.join(root, "store");
  const link = path.join(scope, "dep");
  fs.mkdirSync(path.join(scope, "@nested"), { recursive: true });
  fs.mkdirSync(store);
  const kind = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(store, link, kind);
  const loops = ["@first", "@second"].map((name) => path.join(holder, name));
  for (const loop of loops) fs.symlinkSync(holder, loop, kind);
  const members = new Map<string, string>();
  for (const file of [path.join(root, "app.ts"), path.join(store, "dep.ts")]) {
    fs.writeFileSync(file, "export {};");
    members.set(file, file);
  }
  const listings: string[] = [];
  const watch = new MemberLinkWatch(
    {
      hears: () => () => true,
      onArrived: () => {},
      onError: (error) => {
        throw error;
      },
      onMoved: () => {},
      onStanding: () => {},
      openDirectoryWatch: authorDirectoryWatches().open,
    },
    ((directory: string, options: { withFileTypes: true }) => {
      if (directory === holder || directory.startsWith(holder + path.sep)) {
        listings.push(directory);
        // Count an illegal descent but keep the unrepaired walk finite.
        if (path.relative(holder, directory).includes(path.sep)) return [];
      }
      return fs.readdirSync(directory, options);
    }) as typeof fs.readdirSync,
  );
  try {
    watch.follow(members);
    watch.follow(new Map(members));
    assert.deepEqual(
      listings.sort(),
      [holder, scope, ...loops].sort(),
      "listed a package as another scope",
    );
    assert.equal(watch.hear(link), true, "lost a scoped package link");
  } finally {
    watch.close();
  }
}
