import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PlaceWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/PlaceWatch";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorDirectoryWatches } from "../../internal/authorDirectoryWatches";

/**
 * Verifies single places are asked again after everything a watch can say, and
 * only then.
 *
 * A backend that ended each watch it opened kept the thread busy without a word
 * (samchon/ttsc#2495).
 *
 * 1. Wait at a place and at one below it, in both orders. The nearest existing
 *    directory has the one watch, and the entry that is both a step and a place
 *    is told as a place. The name of a directory above asks as well.
 * 2. Deliver an unrelated name, the next step in other spellings, no name, a gap
 *    and the directory's own name. Preserve a literal POSIX backslash. Close
 *    while a decision is due and require no report.
 * 3. End the watch of a directory that stands: it is opened again once, and a
 *    second failure is reported and left to the next `settle`. An event between
 *    two failures gives a new attempt. End the watch of a directory that was
 *    removed or replaced: nothing is reported and the nearest directory is
 *    watched.
 * 4. Refuse one of two watches: it is asked for and reported once. Once no place
 *    needs that directory, nothing is incomplete any more. Create a place
 *    together with the one its owner waits at next, where no watch has to open:
 *    both are told. Wait below a folder missing from the root of the disk: the
 *    root gets no watch.
 * 5. Close while a move is told: no watch opens afterwards, and an event that
 *    still arrives schedules nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner decides over real directories; only the backend's watches are authored.
 * @evidence contracts/testing.md#independent-expectations The authored tree fixes the nearest directory and what stands; the counts follow from one attempt per failure.
 * @evidence contracts/testing.md#distinguishing-cases Both orders of nested places, case, normalization, a literal backslash and deeper spellings against an unrelated name, a standing, removed and replaced directory, and a refusal beside a successful open.
 * @evidence contracts/testing.md#execution-ownership One in-process owner over a test-owned directory; no process or native watch starts.
 */
export async function test_place_watch_asks_its_places_whatever_its_watches_say(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-place-watch-"),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const turn = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));
  const open = (
    places: readonly string[],
    refuse?: (location: string) => void,
  ) => {
    const backend = authorDirectoryWatches(refuse);
    const errors: unknown[] = [];
    const moved: string[] = [];
    const watch = new PlaceWatch<{ path: string }>({
      hears: () => () => false,
      moved: ({ path: location }) => fs.existsSync(location),
      onError: (error) => errors.push(error),
      onMoved: (gone) => {
        moved.push(...gone.map(({ path: location }) => location));
        return [];
      },
      openDirectoryWatch: backend.open,
    });
    watch.expect(places.map((location) => ({ path: location })));
    watch.settle();
    return {
      active: () =>
        backend.watches
          .filter(({ active }) => active)
          .map(({ location }) => location)
          .sort(),
      errors,
      moved,
      watch,
      watches: backend.watches,
    };
  };

  // 1.
  for (const [index, order] of [
    [0, 1],
    [1, 0],
  ].entries()) {
    const root = at(`nested-${index}`);
    fs.mkdirSync(root);
    const step = path.join(root, "a");
    const nested = [path.join(step, "b"), path.join(step, "b", "c")];
    const { active, moved, watch } = open(order.map((i) => nested[i]!));
    assert.deepEqual(active(), [root]);
    // One that was replaced names nothing below it (samchon/ttsc#2516).
    for (const [location, asks] of [
      [base, true],
      [root, true],
      [path.join(base, "other"), false],
    ] as const) {
      assert.equal(
        watch.hear(location),
        false,
        "a directory above is no place",
      );
      assert.equal(watch.pending, asks, location);
      await turn();
    }
    fs.mkdirSync(step);
    assert.equal(watch.hear(step), false, "a step is no place");
    assert.equal(watch.hear(path.join(root, "other")), false);
    await turn();
    assert.deepEqual(active(), [step]);
    assert.equal(watch.hear(nested[0]!), true, "a step can be a place too");
    fs.mkdirSync(nested[0]!);
    await turn();
    assert.deepEqual(moved, [nested[0]]);
    assert.deepEqual(active(), [nested[0]]);
    // Lost names ask without naming a place.
    fs.writeFileSync(nested[1]!, "");
    assert.equal(watch.hear(), false);
    await turn();
    assert.deepEqual(moved, nested);
    assert.deepEqual(active(), []);
    watch.close();
  }

  // 2.
  const names = at("names");
  fs.mkdirSync(names);
  const accented = "caf\u00e9";
  const heard = open([path.join(names, accented)]);
  const say = (name: string | null, gap?: boolean): boolean => {
    heard.watches[0]!.listener("rename", name, gap);
    return heard.watch.pending;
  };
  assert.equal(say("other"), false);
  for (const [name, gap] of [
    [accented, undefined],
    [accented.toUpperCase(), undefined],
    [accented.normalize("NFD"), undefined],
    [`${accented}/deeper`, undefined],
    [`${accented}\\deeper`, undefined],
    [null, undefined],
    ["other", true],
    ["names", undefined],
  ] as const) {
    assert.equal(say(name, gap), true, `${name} asks`);
    await turn();
    assert.equal(heard.watch.pending, false);
  }
  assert.deepEqual(heard.moved, []);
  assert.equal(heard.watches.length, 1, "asking opens nothing");
  if (path.sep === "/") {
    const literal = "a\\b";
    const file = path.join(names, literal);
    const waiting = open([file]);
    try {
      fs.writeFileSync(file, "");
      waiting.watches[0]!.listener("rename", literal);
      await turn();
      assert.deepEqual(waiting.moved, [file], "lost a literal backslash");
    } finally {
      waiting.watch.close();
    }
  }
  const variant = path.join(names, accented.toUpperCase());
  assert.equal(heard.watch.hear(variant), false);
  assert.equal(heard.watch.pending, true);
  await turn();

  fs.writeFileSync(path.join(names, accented), "");
  assert.equal(say(null), true);
  heard.watch.close();
  assert.equal(heard.watch.pending, false);
  await turn();
  assert.deepEqual(heard.moved, []);
  assert.deepEqual(heard.active(), []);

  // 3.
  const standing = at("standing");
  fs.mkdirSync(standing);
  const ended = open([path.join(standing, "place")]);
  const fail = async (from: typeof ended): Promise<void> => {
    from.watches.at(-1)!.fail(new Error("ended"));
    for (let i = 0; i < 3; ++i) await turn();
  };
  await fail(ended);
  assert.equal(ended.watches.length, 2, "opened again");
  assert.equal(ended.errors.length, 0);
  assert.equal(ended.watch.incomplete, false);
  await fail(ended);
  assert.equal(ended.watches.length, 2, "not again and again");
  assert.equal(ended.errors.length, 1);
  assert.equal(ended.watch.incomplete, true);
  ended.watch.settle();
  assert.equal(ended.watches.length, 3);
  assert.equal(ended.watch.incomplete, false);
  ended.watches.at(-1)!.listener("rename", "other");
  await fail(ended);
  assert.equal(ended.watches.length, 4, "one that delivered is tried again");
  assert.equal(ended.errors.length, 1);
  ended.watch.close();

  const parent = at("parent");
  const child = path.join(parent, "child");
  fs.mkdirSync(child, { recursive: true });
  const gone = open([path.join(child, "place")]);
  for (let i = 0; i < 2; ++i) {
    fs.renameSync(child, at(`former-${i}`));
    fs.mkdirSync(child);
    await fail(gone);
    assert.deepEqual(gone.active(), [child]);
  }
  fs.rmdirSync(child);
  await fail(gone);
  assert.deepEqual(gone.active(), [parent]);
  assert.deepEqual(gone.errors, []);
  gone.watch.close();

  // 4.
  const asked: string[] = [];
  const denied = at("denied");
  fs.mkdirSync(denied);
  const partly = open(
    [path.join(denied, "place"), path.join(standing, "place")],
    (location) => {
      asked.push(location);
      if (location === denied) throw new Error("denied");
    },
  );
  assert.deepEqual(asked, [denied, standing]);
  assert.equal(partly.errors.length, 1);
  assert.deepEqual(partly.active(), [standing]);
  assert.equal(partly.watch.incomplete, true);
  partly.watch.expect([{ path: path.join(standing, "place") }]);
  partly.watch.settle();
  assert.equal(partly.watch.incomplete, false, "nobody waits there any more");
  assert.deepEqual(asked, [denied, standing]);
  partly.watch.close();

  const holder = at("whole", "holder");
  const inner = path.join(holder, "inner");
  fs.mkdirSync(path.dirname(holder));
  const told: string[] = [];
  const whole = new PlaceWatch<{ path: string }>({
    hears: () => () => true,
    moved: ({ path: location }) => fs.existsSync(location),
    onError: (error) => assert.fail(String(error)),
    onMoved: (gone) => {
      told.push(...gone.map(({ path: location }) => location));
      return told.at(-1) === holder ? [{ path: inner }] : [];
    },
    openDirectoryWatch: () => assert.fail("the topology hears it all"),
  });
  whole.expect([{ path: holder }]);
  whole.settle();
  fs.mkdirSync(inner, { recursive: true });
  assert.equal(whole.hear(holder), true);
  await turn();
  assert.deepEqual(told, [holder, inner]);
  whole.close();

  const disk = open([
    path.join(path.parse(base).root, "ttsc-no-such-folder", "place"),
  ]);
  assert.deepEqual(disk.active(), []);
  disk.watch.close();

  // 5.
  const last = at("last");
  fs.writeFileSync(last, "");
  const closing = new PlaceWatch<{ path: string }>({
    hears: () => () => false,
    moved: ({ path: location }) => fs.existsSync(location),
    onError: (error) => assert.fail(String(error)),
    onMoved: () => {
      closing.close();
      return [{ path: at("after", "place") }];
    },
    openDirectoryWatch: () => assert.fail("a closed owner opens no watch"),
  });
  closing.expect([{ path: last }]);
  closing.settle();
  closing.hear();
  assert.equal(closing.pending, false);
}
