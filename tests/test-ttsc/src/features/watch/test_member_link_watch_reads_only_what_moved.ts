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
 *    directory is.
 * 3. Create a virtual store in the nearer `node_modules`, and a `node_modules`
 *    below a folder inside the package: events without a name move nothing.
 * 4. Create the package's directory in the nearer one, then put another in its
 *    place: each is told once as an arrival, not as a move (samchon/ttsc#2515).
 *    Then move the link, and replace the whole directory that holds it
 *    (samchon/ttsc#2516): each is told as a move.
 * 5. End a watch twice: it is reported, and the next build opens it again though
 *    its members are the same (samchon/ttsc#2495).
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
  const lead = (version: number): void => {
    if (fs.existsSync(link))
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    fs.symlinkSync(
      store(version),
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
  };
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
    const arrived: string[] = [];
    const errors: unknown[] = [];
    const listed: string[] = [];
    const moved: string[][] = [];
    const watch = new MemberLinkWatch(
      {
        hears: () => () => heard,
        onArrived: (location) => arrived.push(location),
        onError: (error) => errors.push(error),
        onMoved: (links) => moved.push([...links]),
        openDirectoryWatch: backend.open,
      },
      ((location: string, options: { withFileTypes: true }) => {
        // What lies above the workspace is this system's own.
        if (location.startsWith(base)) listed.push(location);
        return fs.readdirSync(location, options);
      }) as typeof fs.readdirSync,
    );
    return {
      arrivals: () => arrived.splice(0),
      errors,
      listings: () => listed.splice(0).sort(),
      moves: async (): Promise<string[][]> => {
        assert.equal(watch.hear(), false, "no name names no link");
        await turn();
        return moved.splice(0);
      },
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

    // 3.
    create(path.join(nearer, ".store", "other@1", "index.d.ts"));
    create(path.join(store(1), "dist", "node_modules", "dep", "index.d.ts"));
    assert.deepEqual(await heard.moves(), []);
    assert.deepEqual(heard.arrivals(), []);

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
}
