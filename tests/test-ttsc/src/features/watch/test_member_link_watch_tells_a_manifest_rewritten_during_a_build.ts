import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies a package that supplies nothing yet is told as an arrival when only
 * its manifest was rewritten while the build ran.
 *
 * A manifest decides what the package supplies, and a rewrite leaves the time
 * of its directory alone. Nothing heard it, since the package is heard only
 * after the build.
 *
 * 1. Follow a member that depends on a linked package which stood before the
 *    build: nothing is told.
 * 2. Rewrite that package's manifest after a build began: it is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner compares real files with the start of a build; what it tells the topology is recorded.
 * @evidence contracts/testing.md#independent-expectations The one arrival follows from the one file written after the authored start.
 * @evidence contracts/testing.md#distinguishing-cases The same package with and without the rewrite.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_tells_a_manifest_rewritten_during_a_build(): Promise<void> {
  const { age, at, create, files, members, open, point } =
    await authorMemberLinks();
  const late = at("node_modules", "late");
  const manifest = at("packages", "late", "package.json");
  files.push(create(at("packages", "host", "lib", "index.d.ts")));
  create(at("packages", "late", "src", "index.ts"));
  point(at("node_modules", "host"), at("packages", "host"));
  point(late, at("packages", "late"));
  fs.writeFileSync(
    at("packages", "host", "package.json"),
    JSON.stringify({ dependencies: { late: "1" } }),
    "utf8",
  );
  fs.writeFileSync(manifest, "{}", "utf8");
  await age();

  // 1.
  const settled = open(false);
  try {
    settled.watch.follow(members(), Date.now());
    assert.deepEqual(settled.stood, [[late, path.join(late, "src")]]);
    assert.deepEqual(settled.arrivals(), []);
  } finally {
    settled.watch.close();
  }

  // 2.
  const built = open(false);
  try {
    const startedAt = Date.now();
    fs.writeFileSync(manifest, '{ "main": "src/index.ts" }', "utf8");
    built.watch.follow(members(), startedAt);
    assert.deepEqual(built.arrivals(), [late], "its manifest changed");
  } finally {
    built.watch.close();
  }
}
