import assert from "node:assert/strict";

import { AuthoredWatchLoop } from "../../internal/AuthoredWatchLoop";

/**
 * Verifies a watch of single files builds those files at every change, without
 * a session of the project.
 *
 * Such a build reports its Program through a callback of its own. A watch that
 * drops it lists the project, or never hears an import appear.
 *
 * 1. Name one file: its build is asked for that file, answers the membership, and
 *    keeps the screen as asked. Edit the file: it is built again.
 * 2. Leave an import unresolved in a failed build: the compiler is asked once
 *    where it would appear.
 * 3. Stop: no session of a project was opened or closed.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop runs with the real topology over a real project; the files each build was asked for, the listings and the output are observed.
 * @evidence contracts/testing.md#independent-expectations The files are those of the authored command line, and each count follows from the authored builds.
 * @evidence contracts/testing.md#distinguishing-cases A passed and a failed build of one file. That a project's build hands on its unresolved imports belongs to test_watch_loop_answers_for_every_part_it_joins.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project; events, builds and signals are supplied, so no process, thread or native watcher starts.
 */
export async function test_watch_loop_builds_only_the_files_it_was_given(): Promise<void> {
  const [project] = await AuthoredWatchLoop.projects(1);
  const watch = AuthoredWatchLoop.open(project!, [
    "src/main.ts",
    "--preserveWatchOutput",
  ]);
  try {
    // 1.
    assert.equal(await watch.settle(), 1);
    assert.deepEqual(watch.files, [["src/main.ts"]]);
    assert.equal(watch.listings(), 0, "its Program answers the membership");
    assert.ok(!watch.output.includes("\x1bc"), "the screen is kept");
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 2);
    assert.deepEqual([watch.files.length, watch.builds.length], [2, 0]);

    // 2.
    assert.equal(watch.located(), 0);
    watch.next(() => ({
      diagnostics: [
        { category: "error", code: 2307, file: null, messageText: "missing" },
      ],
      status: 2,
    }));
    watch.edit("main.ts");
    assert.equal(await watch.settle(), 3);
    assert.equal(watch.located(), 1, "a failed build's import is waited for");
  } finally {
    await watch.stop();
  }

  // 3.
  assert.deepEqual(watch.closed, [], "it has no session");
}
