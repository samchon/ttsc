import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies a link that moved while a build ran is told as a move, and not as an
 * arrival beside it.
 *
 * It was told as both, so one moved link started two builds
 * (samchon/ttsc#2894).
 *
 * 1. Point the package's link at another version during the build. One move is
 *    told, its late event tells nothing, and the package is heard inside.
 * 2. Follow the members of the build that read it: nothing is told.
 * 3. Create a link in the nearer `node_modules` during a build: the same holds.
 * 4. Create a link no member came through during a build. After the next build it
 *    leads elsewhere, and nothing is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner reads real links; what it tells the topology is recorded.
 * @evidence contracts/testing.md#independent-expectations One link moves in each case, so one build has to read it.
 * @evidence contracts/testing.md#distinguishing-cases The link of a member, a nearer one and an unrelated one, each with its late event, and the reports after them.
 * @evidence contracts/testing.md#execution-ownership One in-process owner per case over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_tells_a_link_moved_during_a_build_once(): Promise<void> {
  const { age, at, create, files, link, members, nearer, open, point, store } =
    await authorMemberLinks();
  const inside = (location: string): string[] => [
    location,
    path.join(location, "dist"),
  ];

  /** Move a link after a build began, and follow what that build reported. */
  const build = async (location: string, target: string) => {
    await age();
    const links = open(false);
    const startedAt = Date.now();
    point(location, target);
    links.watch.follow(members(), startedAt);
    assert.deepEqual(await links.moves(), [[]], "one move is told");
    assert.deepEqual(links.arrivals(), [], "and no arrival");
    assert.equal(links.watch.hear(location), true, "the link decides alone");
    assert.deepEqual(await links.moves(), [], "its event arrives late");
    assert.deepEqual(links.arrivals(), []);
    return links;
  };

  // 1.
  const moved = await build(link, store(2));
  try {
    assert.deepEqual(moved.stood, [inside(link)], "it is heard inside");

    // 2.
    files[1] = path.join(store(2), "dist", "index.d.ts");
    await age();
    moved.watch.follow(members(), Date.now());
    assert.deepEqual(await moved.moves(), []);
    assert.deepEqual(moved.arrivals(), []);
  } finally {
    moved.watch.close();
  }

  // 3.
  const closer = path.join(nearer, "dep");
  const beside = await build(closer, store(1));
  try {
    assert.deepEqual(beside.stood, [inside(closer)]);
  } finally {
    beside.watch.close();
  }
  if (process.platform === "win32") fs.rmdirSync(closer);
  else fs.unlinkSync(closer);

  // 4.
  const other = at("node_modules", "other");
  create(at("elsewhere", "dist", "index.d.ts"));
  const unrelated = await build(other, at("elsewhere"));
  try {
    await age();
    unrelated.watch.follow(members(), Date.now());
    point(other, store(1));
    assert.equal(unrelated.watch.hear(other), false, "no member needs it");
    assert.deepEqual(await unrelated.moves(), []);
    assert.deepEqual(unrelated.arrivals(), []);
  } finally {
    unrelated.watch.close();
  }
}
