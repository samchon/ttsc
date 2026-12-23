import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies a package installed where the topology hears nothing is told once.
 *
 * An installed declaration may have looked for it in vain, which `skipLibCheck`
 * tells nobody (samchon/ttsc#2542).
 *
 * 1. Install a package, repeat its event, remove it and install it again: it and
 *    its return are told once each. A removal and a cache tell nothing.
 * 2. Install a scope, then a package of it: each is told once.
 * 3. Follow members beside a nearer package that stood before and is empty: it is
 *    given to be heard, once (samchon/ttsc#2578).
 * 4. Install one while a build runs: it is told when that build's members are
 *    followed. What a package manager hides is not.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner reads real directories; events reach it through authored watches, and what it tells the topology is recorded.
 * @evidence contracts/testing.md#independent-expectations Each telling is written beside the install that causes it.
 * @evidence contracts/testing.md#distinguishing-cases A package, a repeated event, a removal, a return, a cache, a scope and a package of it, one that stood before, and one that arrived during a build.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_tells_an_install_once(): Promise<void> {
  const { age, at, create, files, members, nearer, open, turn } =
    await authorMemberLinks();
  const packages = at("node_modules");
  const standing = path.join(nearer, "dep");
  fs.mkdirSync(standing);
  await age();
  const links = open(false);
  try {
    links.watch.follow(members());
    const tells = async (
      expected: string[],
      holder: string,
      name: string,
      message: string,
    ): Promise<void> => {
      const watches = links.watches.filter(
        ({ active, location }) => active && location === holder,
      );
      assert.equal(watches.length, 1, `${message}: one watch hears it`);
      watches[0]!.listener("rename", name);
      await turn();
      assert.deepEqual(links.arrivals(), expected, message);
    };

    // 1.
    const peer = path.join(packages, "peer");
    create(path.join(peer, "index.d.ts"));
    await tells([peer], packages, "peer", "a package");
    await tells([], packages, "peer", "the same one again");
    fs.rmSync(peer, { recursive: true });
    await tells([], packages, "peer", "a removed package");
    create(path.join(peer, "index.d.ts"));
    await tells([peer], packages, "peer", "its return");
    create(path.join(packages, ".cache", "entry"));
    await tells([], packages, ".cache", "a cache");

    // 2.
    const scope = path.join(packages, "@types");
    create(path.join(scope, "peer", "index.d.ts"));
    await tells([scope], packages, "@types", "a scope");
    files.push(create(at("app", "src", "last", "value.ts")));
    links.watch.follow(members());
    assert.deepEqual(links.arrivals(), []);
    const scoped = path.join(scope, "scoped");
    create(path.join(scoped, "index.d.ts"));
    await tells([scoped], scope, "scoped", "a package of the scope");
    assert.deepEqual(await links.moves(), []);

    // 3.
    assert.deepEqual(
      links.stood,
      [[standing]],
      "the empty nearer package is given once",
    );
  } finally {
    links.watch.close();
  }

  // 4.
  await age();
  const raced = open(false);
  try {
    const startedAt = Date.now();
    const during = path.join(packages, "during");
    create(path.join(during, "index.d.ts"));
    // A store an install makes at the same time is no package.
    create(path.join(packages, ".during", "entry"));
    raced.watch.follow(members(), startedAt);
    assert.deepEqual(raced.arrivals(), [during], "installed during the build");
  } finally {
    raced.watch.close();
  }
}
