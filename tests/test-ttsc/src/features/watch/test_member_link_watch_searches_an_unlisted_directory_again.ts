import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorMemberLinks } from "../../internal/authorMemberLinks";

/**
 * Verifies a directory of packages that stands and cannot be listed is told,
 * and is searched again until its links are known (samchon/ttsc#3897).
 *
 * A process without a free file descriptor cannot list one. Taken for an empty
 * directory, it would hide a link that an install points elsewhere later.
 *
 * 1. Refuse the listing for two builds with equal members. Each tells the error,
 *    and the watch does not count as complete.
 * 2. List it for the third build, whose members are equal again. The watch is
 *    complete, and the link in the directory is heard.
 * 3. Refuse the listing after an event. It is told once, however many events
 *    follow. The next listing tells the package that arrived meanwhile.
 * 4. Follow members beside a `node_modules` that is a file, and beside one that
 *    vanishes while it is listed. Neither holds a link, and nothing is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner reads a real workspace. What it tells the topology and whether it counts as complete are compared.
 * @evidence contracts/testing.md#independent-expectations The case decides which listing fails, which link moves and which package arrives, so every told value is authored.
 * @evidence contracts/testing.md#distinguishing-cases A failed listing counts as an empty directory on the unrepaired code, so step 1 hears nothing and step 2 misses the link. A watch that tells every failure fails step 4.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned workspace. The refusal is supplied, and no process or native watch starts.
 */
export async function test_member_link_watch_searches_an_unlisted_directory_again(): Promise<void> {
  const failures = new TestFailureLedger();
  await failures.rowAsync("a build", refusesBuilds);
  await failures.rowAsync("an event", refusesEvents);
  for (const [name, replace] of [
    ["a file", (location: string) => fs.writeFileSync(location, "")],
    ["a vanished directory", undefined],
  ] as const)
    await failures.rowAsync(name, () => holdsNothing(replace));
  failures.throwIfFailed("a directory of packages was judged by its failure");
}

const refusal = Object.assign(new Error("too many open files"), {
  code: "EMFILE",
});

/** Steps 1 and 2. */
async function refusesBuilds(): Promise<void> {
  const { at, link, members, open, point, store } = await authorMemberLinks();
  let refusing = true;
  const { errors, moves, watch } = open(true, (location) => {
    if (refusing && location === at("node_modules")) throw refusal;
  });
  try {
    for (const builds of [1, 2]) {
      watch.follow(members());
      assert.deepEqual(
        errors,
        new Array(builds).fill(refusal),
        "a build passed over a directory that was not listed",
      );
      assert.equal(watch.incomplete, true);
    }
    refusing = false;
    watch.follow(members());
    assert.equal(errors.length, 2);
    assert.equal(watch.incomplete, false);
    point(link, store(2));
    assert.deepEqual(await moves(), [[link]]);
  } finally {
    watch.close();
  }
}

/** 3. */
async function refusesEvents(): Promise<void> {
  const { at, create, members, open } = await authorMemberLinks();
  let refusing = false;
  const { arrivals, errors, moves, watch } = open(false, (location) => {
    if (refusing && location === at("node_modules")) throw refusal;
  });
  try {
    watch.follow(members());
    assert.deepEqual([errors, watch.incomplete], [[], false]);
    refusing = true;
    const late = at("node_modules", "late");
    create(path.join(late, "index.d.ts"));
    for (let events = 0; events < 2; ++events) {
      assert.deepEqual(await moves(), []);
      assert.deepEqual([errors, watch.incomplete], [[refusal], true]);
    }
    assert.deepEqual(arrivals(), []);
    refusing = false;
    assert.deepEqual(await moves(), []);
    assert.deepEqual(arrivals(), [late]);
    assert.deepEqual([errors, watch.incomplete], [[refusal], false]);
  } finally {
    watch.close();
  }
}

/**
 * 4.
 *
 * @param replace What takes the place of the directory before it is listed; it
 *   is gone at the listing otherwise.
 */
async function holdsNothing(
  replace?: (location: string) => void,
): Promise<void> {
  const { members, nearer, open } = await authorMemberLinks();
  if (replace !== undefined) {
    fs.rmdirSync(nearer);
    replace(nearer);
  }
  let asked = 0;
  const { errors, watch } = open(true, (location) => {
    if (location !== nearer) return;
    ++asked;
    if (replace === undefined) fs.rmdirSync(nearer);
  });
  try {
    watch.follow(members());
    assert.equal(asked, 1);
    assert.deepEqual([errors, watch.incomplete], [[], false]);
  } finally {
    watch.close();
  }
}
