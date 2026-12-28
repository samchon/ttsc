import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies a package that a member's package depends on, and that supplies
 * nothing yet, is heard as its manner of installing asks for.
 *
 * Its declarations looked for that package in vain. One that is linked gets its
 * files in place, while an installed one is only ever replaced as a whole.
 *
 * 1. Let the package depend on a linked package that is not built and on an
 *    installed one without declarations, beside a linked one nothing depends
 *    on: only the first is given to be heard (samchon/ttsc#2603).
 * 2. Replace all three: either dependency is told once, and the third tells
 *    nothing.
 * 3. Follow a member of a package that is itself linked, as a workspace does. Once
 *    its manifest names a linked package that is not built, that one is given
 *    to be heard (samchon/ttsc#2626).
 * 4. Name one more in a manifest that begins with a byte order mark, as Windows
 *    PowerShell 5 writes it: that one is given to be heard as well.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner reads real manifests, directories and links; what it tells the topology is recorded.
 * @evidence contracts/testing.md#independent-expectations Which packages count follows from the authored manifests and from where Node's resolution finds each name.
 * @evidence contracts/testing.md#distinguishing-cases A linked, an installed, an absent and an unnamed package; a manifest of an installed and of a linked member, without and with the name, and with a byte order mark.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_hears_what_its_packages_depend_on(): Promise<void> {
  const { age, at, create, files, members, open, point, store } =
    await authorMemberLinks();
  const packages = at("node_modules");
  fs.writeFileSync(
    path.join(store(1), "package.json"),
    JSON.stringify({
      dependencies: { absent: "1", plain: "1" },
      peerDependencies: { linked: "1" },
    }),
    "utf8",
  );
  const linked = path.join(packages, "linked");
  const plain = path.join(packages, "plain");
  const stray = path.join(packages, "stray");
  for (const name of ["linked", "built", "stray"])
    create(at("packages", name, "src", "index.ts"));
  // Neither can supply anything while the package itself does not.
  for (const name of [".git", "node_modules"])
    create(at("packages", "linked", name, "inner", "index.d.ts"));
  create(path.join(plain, "lib", "index.js"));
  point(linked, at("packages", "linked"));
  point(stray, at("packages", "stray"));
  await age();
  const standing = [linked, path.join(linked, "src")];
  const links = open(false);
  try {
    // 1.
    links.watch.follow(members());
    assert.deepEqual(
      links.stood,
      [standing],
      "of the three, only the linked dependency is heard inside",
    );
    assert.deepEqual(links.arrivals(), []);

    // 2.
    point(linked, at("packages", "built"));
    point(stray, at("packages", "built"));
    fs.renameSync(plain, at("former-plain"));
    create(path.join(plain, "lib", "index.js"));
    assert.deepEqual(await links.moves(), []);
    assert.deepEqual(links.arrivals().sort(), [linked, plain]);
    assert.deepEqual(await links.moves(), []);
    assert.deepEqual(links.arrivals(), [], "told once");
  } finally {
    links.watch.close();
  }

  // 3.
  const manifest = at("packages", "host", "package.json");
  const late = path.join(packages, "late");
  files.push(create(at("packages", "host", "lib", "index.d.ts")));
  create(at("packages", "late", "src", "index.ts"));
  point(path.join(packages, "host"), at("packages", "host"));
  point(late, at("packages", "late"));
  fs.writeFileSync(manifest, "{}", "utf8");
  const workspace = open(false);
  try {
    workspace.watch.follow(members());
    assert.deepEqual(workspace.stood, [standing], "nothing names it yet");
    fs.writeFileSync(
      manifest,
      JSON.stringify({ dependencies: { late: "1" } }),
      "utf8",
    );
    files.push(create(at("app", "src", "end", "value.ts")));
    workspace.watch.follow(members());
    assert.deepEqual(
      workspace.stood,
      [standing, [late, path.join(late, "src")]],
      "a linked member's dependency is heard inside",
    );

    // 4.
    const marked = path.join(packages, "marked");
    create(at("packages", "marked", "src", "index.ts"));
    point(marked, at("packages", "marked"));
    fs.writeFileSync(
      manifest,
      `\uFEFF${JSON.stringify({ dependencies: { late: "1", marked: "1" } })}`,
      "utf8",
    );
    files.push(create(at("app", "src", "last", "value.ts")));
    workspace.watch.follow(members());
    assert.deepEqual(
      workspace.stood.slice(2),
      [[marked, path.join(marked, "src")]],
      "a manifest behind a byte order mark names its dependencies",
    );
  } finally {
    workspace.watch.close();
  }
}
