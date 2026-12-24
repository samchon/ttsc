import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies a package that appears nearer to a source is told as an arrival, a
 * link that leads elsewhere as a move, and nothing beside a package for one.
 *
 * A move starts a build at once. A directory that just appeared may be empty
 * yet, so the topology decides that one as every created directory.
 *
 * 1. Create a virtual store in the nearer `node_modules`, and a `node_modules`
 *    below a folder inside the package: events without a name move nothing.
 * 2. Create a `node_modules` that holds another package beside a source, and one
 *    that holds the same package in the package's own folder: only the second
 *    is told. The topology hears what the first holds.
 * 3. Create the package's directory in the nearer one, then put another in its
 *    place: each is told once as an arrival, not as a move
 *    (samchon/ttsc#2515).
 * 4. Move the link, and replace the whole directory that holds it
 *    (samchon/ttsc#2516): each is told as a move.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner reads real directories and links; what it tells the topology is recorded.
 * @evidence contracts/testing.md#independent-expectations Node's resolution fixes which directories can supply the package.
 * @evidence contracts/testing.md#distinguishing-cases A store, a folder of a package and another package, which count for nothing, against the package that does; a created and a replaced directory; a moved link and a replaced holder.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_tells_an_arrival_from_a_move(): Promise<void> {
  const { at, create, link, members, nearer, open, point, store, turn } =
    await authorMemberLinks();
  const links = open(true);
  try {
    links.watch.follow(members());

    // 1.
    create(path.join(nearer, ".store", "other@1", "index.d.ts"));
    create(path.join(store(1), "dist", "node_modules", "dep", "index.d.ts"));
    assert.deepEqual(await links.moves(), []);
    assert.deepEqual(links.arrivals(), []);

    // 2.
    const beside = at("app", "src", "node_modules");
    create(path.join(beside, "other", "index.d.ts"));
    const nested = path.join(store(1), "node_modules", "dep");
    create(path.join(nested, "index.d.ts"));
    assert.deepEqual(await links.moves(), []);
    assert.deepEqual(links.arrivals(), [nested]);
    fs.rmSync(beside, { recursive: true });

    // 3.
    const closer = path.join(nearer, "dep");
    for (const message of ["created", "replaced"]) {
      if (fs.existsSync(closer)) fs.renameSync(closer, at("former"));
      fs.mkdirSync(closer);
      assert.equal(links.watch.hear(closer), false, "the topology decides it");
      await turn();
      assert.deepEqual(links.arrivals(), [closer], message);
      assert.deepEqual(await links.moves(), []);
      assert.deepEqual(links.arrivals(), [], "told once");
    }

    // 4.
    point(link, store(2));
    assert.equal(links.watch.hear(link), true, "the link is named");
    await turn();
    assert.deepEqual(await links.moves(), [[link]]);
    fs.renameSync(at("node_modules"), at("backup"));
    create(path.join(store(1), "dist", "index.d.ts"));
    point(link, store(1));
    assert.equal(links.watch.hear(at("node_modules")), false);
    await turn();
    assert.deepEqual(await links.moves(), [[link]], "replaced as a whole");
    assert.deepEqual(links.arrivals(), []);
    assert.deepEqual(links.watches, [], "the topology hears them all");
  } finally {
    links.watch.close();
  }
}
