import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { MemberLinkWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/MemberLinkWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the links of the members are read once while their directories
 * stand, and that nothing beside a package stands for one.
 *
 * 1. Follow a project whose package lies in a virtual store of its workspace: each
 *    directory of packages is listed once.
 * 2. Follow the same members again, then one more in a new directory: nothing is
 *    listed. After a package was installed beside the others, only that
 *    directory is. The source directories hold no packages, and none of those
 *    missing places was resolved.
 * 3. Create a virtual store in the nearer `node_modules`, and a `node_modules`
 *    below a folder inside the package: events without a name move nothing.
 *    Then create a `node_modules` that holds another package beside a source,
 *    and one that holds the same package in the package's own folder: only the
 *    second is told. The topology hears what the first holds.
 * 4. Create the package's directory in the nearer one, then put another in its
 *    place: each is told once as an arrival, not as a move (samchon/ttsc#2515).
 *    Then move the link, and replace the whole directory that holds it
 *    (samchon/ttsc#2516): each is told as a move.
 * 5. End a watch twice: it is reported, and the next build opens it again though
 *    its members are the same (samchon/ttsc#2495).
 * 6. Install other packages where the topology hears nothing: a package, its
 *    return after a removal, a scope, a package of it and one installed while
 *    the build ran are told once each. A removal, a cache and a repeated event
 *    tell nothing (samchon/ttsc#2542). The nearer package that stood before is
 *    given to be heard, once (samchon/ttsc#2578).
 * 7. Let the installed package depend on a linked package that is not built and on
 *    an installed one without declarations, beside a linked one nothing depends
 *    on: only the first is given to be heard. A replacement of either
 *    dependency is told once, and one of the third tells nothing
 *    (samchon/ttsc#2603).
 * 8. Follow a member of a package that is itself linked, as a workspace does. Once
 *    its manifest names a linked package that is not built, that one is given
 *    to be heard (samchon/ttsc#2626).
 * 9. Rewrite only the manifest of that package while a build runs: it is told as
 *    an arrival, and it is not when nothing changed.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner reads real directories and links; the listing is counted at its own parameter.
 * @evidence contracts/testing.md#independent-expectations Node's resolution fixes which directories can supply the package; the counts follow from which directories moved.
 * @evidence contracts/testing.md#distinguishing-cases Equal members, a new directory and a moved one; a store and a folder beside a package that count for nothing against the package that does.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace; no process or native watch starts.
 */
export async function test_member_link_watch_reads_only_what_moved(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-member-links-"),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const create = (location: string): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, "export {};\n", "utf8");
    return location;
  };
  const store = (version: number): string =>
    at("node_modules", ".store", `dep@${version}`, "node_modules", "dep");
  const link = at("node_modules", "dep");
  const point = (location: string, target: string): void => {
    if (fs.existsSync(location))
      if (process.platform === "win32") fs.rmdirSync(location);
      else fs.unlinkSync(location);
    fs.symlinkSync(
      target,
      location,
      process.platform === "win32" ? "junction" : "dir",
    );
  };
  const lead = (version: number): void => point(link, store(version));
  const nearer = at("app", "node_modules");
  const files = [
    create(at("app", "src", "main.ts")),
    create(path.join(store(1), "dist", "index.d.ts")),
  ];
  create(path.join(store(2), "dist", "index.d.ts"));
  fs.mkdirSync(nearer);
  lead(1);
  await waitPastFileTimeSlack(base);

  const members = (): Map<string, string> =>
    new Map(files.map((file) => [file, file]));
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  const open = (heard: boolean) => {
    const backend = authorDirectoryWatches();
    /** What was resolved although nothing stands there. */
    const absent: string[] = [];
    const arrived: string[] = [];
    const errors: unknown[] = [];
    const listed: string[] = [];
    const moved: string[][] = [];
    const stood: string[][] = [];
    const watch = new MemberLinkWatch(
      {
        hears: () => () => heard,
        onArrived: (location) => arrived.push(location),
        onError: (error) => errors.push(error),
        onMoved: (links) => moved.push([...links]),
        onStanding: (directories) => stood.push([...directories]),
        openDirectoryWatch: backend.open,
      },
      ((location: string, options: { withFileTypes: true }) => {
        // What lies above the workspace is this system's own.
        if (location.startsWith(base)) listed.push(location);
        return fs.readdirSync(location, options);
      }) as typeof fs.readdirSync,
      (location) => {
        if (!fs.existsSync(location)) absent.push(location);
        return fs.realpathSync.native(location);
      },
    );
    return {
      absent,
      arrivals: () => arrived.splice(0),
      errors,
      listings: () => listed.splice(0).sort(),
      moves: async (): Promise<string[][]> => {
        assert.equal(watch.hear(), false, "no name names no link");
        await turn();
        return moved.splice(0);
      },
      stood,
      watch,
      watches: backend.watches,
    };
  };

  const heard = open(true);
  try {
    // 1.
    const same = members();
    heard.watch.follow(same);
    assert.deepEqual(
      heard.listings(),
      [nearer, at("node_modules"), path.dirname(store(1))].sort(),
    );

    // 2.
    heard.watch.follow(same);
    heard.watch.follow(members());
    files.push(create(at("app", "src", "deep", "value.ts")));
    heard.watch.follow(members());
    assert.deepEqual(heard.listings(), []);
    create(path.join(nearer, "other", "index.d.ts"));
    files.push(create(at("app", "src", "more", "value.ts")));
    heard.watch.follow(members());
    assert.deepEqual(heard.listings(), [nearer]);
    assert.deepEqual(await heard.moves(), []);
    assert.deepEqual(heard.absent, [], "a missing place is not resolved");

    // 3.
    create(path.join(nearer, ".store", "other@1", "index.d.ts"));
    create(path.join(store(1), "dist", "node_modules", "dep", "index.d.ts"));
    assert.deepEqual(await heard.moves(), []);
    assert.deepEqual(heard.arrivals(), []);
    const beside = at("app", "src", "node_modules");
    create(path.join(beside, "other", "index.d.ts"));
    const nested = path.join(store(1), "node_modules", "dep");
    create(path.join(nested, "index.d.ts"));
    assert.deepEqual(await heard.moves(), []);
    assert.deepEqual(heard.arrivals(), [nested]);
    fs.rmSync(beside, { recursive: true });

    // 4.
    const closer = path.join(nearer, "dep");
    for (const message of ["created", "replaced"]) {
      if (fs.existsSync(closer)) fs.renameSync(closer, at("former"));
      fs.mkdirSync(closer);
      assert.equal(heard.watch.hear(closer), false, "the topology decides it");
      await turn();
      assert.deepEqual(heard.arrivals(), [closer], message);
      assert.deepEqual(await heard.moves(), []);
      assert.deepEqual(heard.arrivals(), [], "told once");
    }
    lead(2);
    assert.equal(heard.watch.hear(link), true, "the link is named");
    await turn();
    assert.deepEqual(await heard.moves(), [[link]]);
    fs.renameSync(at("node_modules"), at("backup"));
    create(path.join(store(1), "dist", "index.d.ts"));
    lead(1);
    assert.equal(heard.watch.hear(at("node_modules")), false);
    await turn();
    assert.deepEqual(await heard.moves(), [[link]], "replaced as a whole");
    assert.deepEqual(heard.arrivals(), []);
    assert.deepEqual(heard.watches, [], "the topology hears them all");
  } finally {
    heard.watch.close();
  }

  // 5.
  lead(1);
  const unheard = open(false);
  try {
    const same = members();
    unheard.watch.follow(same);
    const last = () =>
      unheard.watches.filter(({ location }) => location === at("node_modules"));
    assert.equal(last().length, 1);
    for (let i = 0; i < 2; ++i) {
      last().at(-1)!.fail(new Error("ended"));
      await turn();
      await turn();
    }
    assert.equal(last().length, 2);
    assert.equal(unheard.errors.length, 1);
    unheard.watch.follow(same);
    assert.equal(last().length, 3);
    assert.equal(last().at(-1)!.active, true);
  } finally {
    unheard.watch.close();
  }
  assert.ok(unheard.watches.every(({ active }) => !active));

  // 6.
  await waitPastFileTimeSlack(base);
  const packages = at("node_modules");
  const installs = open(false);
  try {
    installs.watch.follow(members());
    const tells = async (
      expected: string[],
      holder: string,
      name: string,
      message: string,
    ): Promise<void> => {
      const watches = installs.watches.filter(
        ({ active, location }) => active && location === holder,
      );
      assert.equal(watches.length, 1, `${message}: one watch hears it`);
      watches[0]!.listener("rename", name);
      await turn();
      assert.deepEqual(installs.arrivals(), expected, message);
    };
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
    const scope = path.join(packages, "@types");
    create(path.join(scope, "peer", "index.d.ts"));
    await tells([scope], packages, "@types", "a scope");
    files.push(create(at("app", "src", "last", "value.ts")));
    installs.watch.follow(members());
    assert.deepEqual(installs.arrivals(), []);
    const scoped = path.join(scope, "scoped");
    create(path.join(scoped, "index.d.ts"));
    await tells([scoped], scope, "scoped", "a package of the scope");
    assert.deepEqual(await installs.moves(), []);
    assert.deepEqual(
      installs.stood,
      [[path.join(nearer, "dep")]],
      "the empty nearer package is given once",
    );
  } finally {
    installs.watch.close();
  }

  await waitPastFileTimeSlack(base);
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

  // 7.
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
  await waitPastFileTimeSlack(base);
  const depended = open(false);
  try {
    depended.watch.follow(members());
    assert.deepEqual(
      depended.stood,
      [[path.join(nearer, "dep")], [linked, path.join(linked, "src")]],
      "of the others, only the linked dependency is heard inside",
    );
    assert.deepEqual(depended.arrivals(), []);
    point(linked, at("packages", "built"));
    point(stray, at("packages", "built"));
    fs.renameSync(plain, at("former-plain"));
    create(path.join(plain, "lib", "index.js"));
    assert.deepEqual(await depended.moves(), []);
    assert.deepEqual(depended.arrivals().sort(), [linked, plain]);
    assert.deepEqual(await depended.moves(), []);
    assert.deepEqual(depended.arrivals(), [], "told once");
  } finally {
    depended.watch.close();
  }

  // 8.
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
    const standing = [
      [path.join(nearer, "dep")],
      [linked, path.join(linked, "src")],
    ];
    assert.deepEqual(workspace.stood, standing, "nothing names it yet");
    fs.writeFileSync(
      manifest,
      JSON.stringify({ dependencies: { late: "1" } }),
      "utf8",
    );
    files.push(create(at("app", "src", "end", "value.ts")));
    workspace.watch.follow(members());
    assert.deepEqual(
      workspace.stood,
      [...standing, [late, path.join(late, "src")]],
      "a linked member's dependency is heard inside",
    );
  } finally {
    workspace.watch.close();
  }

  // 9.
  const entry = at("packages", "late", "package.json");
  fs.writeFileSync(entry, "{}", "utf8");
  await waitPastFileTimeSlack(base);
  const settled = open(false);
  try {
    settled.watch.follow(members(), Date.now());
    assert.deepEqual(settled.arrivals(), []);
  } finally {
    settled.watch.close();
  }
  const built = open(false);
  try {
    const startedAt = Date.now();
    fs.writeFileSync(entry, '{ "main": "src/index.ts" }', "utf8");
    built.watch.follow(members(), startedAt);
    assert.deepEqual(built.arrivals(), [late], "its manifest changed");
  } finally {
    built.watch.close();
  }
}
