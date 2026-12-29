import assert from "node:assert/strict";
import fs from "node:fs";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { authorWorkspacePlans } from "../../internal/authorWorkspacePlans";

/**
 * Verifies that a watched emit over several projects' transforms asks one
 * resident host with one plan file, and never lists the Program again.
 *
 * Such an emit used to start a one-shot build for every save, and a listing
 * beside it when no check named the files: two whole Program loads for an edit
 * of one line (samchon/ttsc#2427). A resident host refuses a plan that lacks a
 * source, so a remembered list can never put a source through a wrong chain.
 *
 * 1. Emit two projects, with and without a transform of the entry's own, and edit
 *    again: one listing in all, one question a save. Let a source join a known
 *    project: a second question, the same plan file. Let a new project join:
 *    another plan file.
 * 2. Emit the entry alone and let a sibling's source join it. Break the host, and
 *    have no private place: one one-shot build over a fresh listing, and no
 *    plan file left.
 *
 * @evidence contracts/testing.md#behavioral-verification The production planner runs over a real workspace; the host, the build and the listing are recorded edges, and the host applies the driver's own coverage rule to the plan file it reads.
 * @evidence contracts/testing.md#independent-expectations Every owner, count and plan name follows from the authored packages and Program files.
 * @evidence contracts/testing.md#distinguishing-cases An own and an absent chain, a known and a new project, an entry alone, a broken host and a missing private directory.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace and plan directory; no compiler or host starts.
 */
export async function test_watch_emit_keeps_one_host_for_every_project(): Promise<void> {
  const ledger = new TestFailureLedger();
  for (const [name, app] of [
    ["the entry has a transform", ["app"]],
    ["the entry has none", []],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const {
        engine,
        entry,
        helper,
        library,
        linked,
        named,
        open,
        schema,
        view,
      } = authorWorkspacePlans();
      // 1. The first cycle lists; every later one asks once.
      const watch = open(app.length === 0 ? [] : [linked]);
      const both = named([entry, "entry"], [engine, "engine"]);
      assert.deepEqual(await watch.save(), {
        asks: 1,
        builds: 0,
        listings: 1,
        loads: 1,
      });
      assert.deepEqual(watch.written(), both);
      assert.deepEqual(watch.labels(), [...app, "engine"]);
      assert.equal(watch.inputs()[schema], "missing");
      const [first] = watch.names;
      assert.deepEqual(await watch.save(), {
        asks: 1,
        builds: 0,
        listings: 0,
        loads: 0,
      });
      assert.deepEqual(watch.written(), both);
      assert.deepEqual(watch.names, [first], "the host keeps its plan file");

      // A source of a known project, then a new project.
      watch.state.program = [entry, engine, helper, library];
      assert.deepEqual(await watch.save(), {
        asks: 2,
        builds: 0,
        listings: 0,
        loads: 0,
      });
      assert.deepEqual(watch.names, [first, first]);
      assert.deepEqual(watch.written(), {
        ...both,
        ...named([helper, "engine"]),
      });
      watch.state.program = [entry, engine, view, library];
      assert.deepEqual(await watch.save(), {
        asks: 2,
        builds: 0,
        listings: 0,
        loads: 2,
      });
      assert.deepEqual(watch.written(), { ...both, ...named([view, "view"]) });
      assert.deepEqual(watch.labels(), [...app, "engine", "view"]);
      assert.equal(watch.names[0], first);
      assert.notEqual(watch.names[1], first, "another chain is another host's");
      assert.equal((await watch.save()).asks, 1);

      // 2. Nothing checks a remembered list once no host answers.
      watch.state.broken = true;
      watch.state.program = [entry, engine, library];
      const fallen = await watch.save();
      assert.deepEqual(
        [fallen.asks, fallen.builds, fallen.listings],
        [1, 1, 1],
        JSON.stringify(fallen),
      );
      assert.deepEqual(watch.written(), both);
      assert.equal(fs.existsSync(watch.names.at(-1)!), false);
      watch.state.broken = false;
      watch.state.homeless = true;
      const homeless = await watch.save();
      assert.deepEqual([homeless.asks, homeless.builds], [0, 1]);
    });

  // The entry's own chain is checked against the Program as well.
  await ledger.rowAsync("the entry alone", async () => {
    const { engine, entry, library, linked, named, open } =
      authorWorkspacePlans();
    const alone = open([linked]);
    alone.state.program = [entry, library];
    assert.deepEqual(await alone.save(), {
      asks: 1,
      builds: 0,
      listings: 1,
      loads: 0,
    });
    assert.deepEqual(alone.written(), named([entry, "entry"]));
    alone.state.program = [entry, engine, library];
    assert.deepEqual(await alone.save(), {
      asks: 2,
      builds: 0,
      listings: 0,
      loads: 1,
    });
    assert.deepEqual(
      alone.written(),
      named([entry, "entry"], [engine, "engine"]),
    );
    alone.state.program = [entry, library];
    await alone.save();
    assert.deepEqual((await alone.save()).asks, 1);
    assert.deepEqual(alone.written(), named([entry, "entry"]));
    assert.deepEqual(alone.labels(), ["app"]);
    alone.state.broken = true;
    const own = await alone.save();
    assert.deepEqual([own.asks, own.builds, own.listings], [1, 1, 1]);
    assert.deepEqual(alone.names.at(-1), "", "an entry alone needs no plan");
  });
  ledger.throwIfFailed("a watched emit of several projects failed");
}
