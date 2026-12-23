import assert from "node:assert/strict";
import fs from "node:fs";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies every change of a watched project starts exactly one build that is
 * told of it, whenever it arrives.
 *
 * A change that starts none leaves old outputs, and one that starts two makes
 * every save cost twice. The hard ones arrive while a build reads the project.
 *
 * 1. The first build is told nothing, answers the membership without a listing,
 *    and its marker follows its diagnostics.
 * 2. One edit starts one build naming it; several within one batch start one, and
 *    an event without an edit starts none.
 * 3. A source created and a member edited while a build runs start exactly one
 *    more, and the created one is heard afterwards and when it leaves.
 * 4. A source created during the first build does so too, whether or not that
 *    build still read it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the builds it starts, their change records and the ordered output are observed.
 * @evidence contracts/testing.md#independent-expectations Each expected change record and build count is written beside the edit that causes it, and the settle reply counts builds independently of the supplied session.
 * @evidence contracts/testing.md#distinguishing-cases Edits before, during and after a build, one and several of them, and a created source that the running build read or missed.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary projects; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_builds_each_change_once(): Promise<void> {
  const [project, ...others] = await AuthoredWatchLoop.projects(3);
  const watch = AuthoredWatchLoop.open(project!);
  const { at, builds, output } = watch;
  try {
    // 1.
    watch.next(() => ({ stderr: "a warning\n", stdout: "a note\n" }));
    assert.equal(await watch.settle(), 1);
    assert.deepEqual(builds.splice(0), [{}]);
    assert.equal(watch.listings(), 0, "the build answers the membership");
    assert.deepEqual(output.splice(0), [
      "[ttsc] watching .\n",
      "\x1bc",
      "[ttsc] rebuilding\n",
      "a note\n",
      "a warning\n",
      "[ttsc] watch build complete\n",
    ]);

    // 2.
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 2);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("main.ts")], complete: true },
    ]);
    watch.edit("peer.ts");
    watch.edit("main.ts");
    watch.edit("peer.ts");
    assert.equal(await watch.settle(), 3);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("main.ts"), at("peer.ts")], complete: true },
    ]);
    // An event without an edit, as a read produces it.
    watch.deliver(at("main.ts"), "change");
    assert.equal(await watch.settle(), 3);

    // 3. The build read its sources before they moved.
    watch.next(() => {
      const programFiles = watch.members();
      watch.edit("peer.ts");
      fs.writeFileSync(at("added.ts"), "export const added = 1;\n");
      watch.deliver(at("added.ts"), "rename");
      return { programFiles };
    });
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 5, "one more build, and no third");
    assert.deepEqual(builds.splice(0).slice(1), [
      {
        changed: [at("added.ts"), at("peer.ts")],
        complete: true,
        invalidate: true,
      },
    ]);
    watch.edit("added.ts");
    assert.equal(await watch.settle(), 6);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("added.ts")], complete: true },
    ]);
    fs.rmSync(at("added.ts"));
    watch.deliver(at("added.ts"), "rename");
    assert.equal(await watch.settle(), 7);
    assert.deepEqual(builds.splice(0), [
      { changed: [at("added.ts")], complete: true, invalidate: true },
    ]);
  } finally {
    await watch.stop();
  }
  assert.deepEqual(watch.errors, []);

  // 4. Nothing listed the project yet.
  for (const [index, root] of others.entries()) {
    const read = index === 1;
    const first = AuthoredWatchLoop.open(root);
    try {
      first.next(() => {
        const before = first.members();
        fs.writeFileSync(first.at("added.ts"), "export const added = 1;\n");
        first.deliver(first.at("added.ts"), "rename");
        return { programFiles: read ? first.members() : before };
      });
      assert.equal(await first.settle(), 2, "one more build, and no third");
      first.edit("added.ts");
      assert.equal(await first.settle(), 3);
      assert.deepEqual(first.builds.at(-1), {
        changed: [first.at("added.ts")],
        complete: true,
      });
    } finally {
      await first.stop();
    }
  }
}
