import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import {
  type WorkspaceProjects,
  openWorkspaceProjects,
} from "../../internal/openWorkspaceProjects";

/**
 * Verifies the result of a delegated project is repeated only while its watch
 * hears everything, and the next check then takes only what it named.
 *
 * A watch can lose a part, or refuse a registration. Silence proves nothing
 * from then on, so the project is checked in every cycle, also in one without
 * an event (samchon/ttsc#2991). Each check loads the whole Program, or selects
 * the plugins again when their watch was lost.
 *
 * 1. Lose each part, refuse each registration, and lose nothing: only the last
 *    case keeps complete batches and the old result.
 * 2. Lose the plugins of one of two projects: that one selects its execution in
 *    every cycle, and its neighbour is not touched.
 * 3. Let every part stand again: one more check loads everything, and the result
 *    is repeated after it (samchon/ttsc#3642). If that check fails, the next one
 *    selects the execution again.
 * 4. Compare every input instead of hearing it: the result stands for that cycle,
 *    or the next check takes the edit that was found (samchon/ttsc#3905).
 *
 * @evidence contracts/testing.md#behavioral-verification The real WorkspaceProjectWatch decides whether it checks and what it tells the check. Each check is recorded with its change.
 * @evidence contracts/testing.md#independent-expectations The unit causes each loss and each recovery, so which cycles can trust the watch is known.
 * @evidence contracts/testing.md#distinguishing-cases The row that lost nothing stands beside the lost ones, a plugin loss beside a source loss, a comparison that reached every input beside one that did not, and a recovery whose check succeeds beside one whose check fails.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_a_delegated_project_is_checked_whole_while_its_watch_may_miss_a_change(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-lost-"),
  );
  const ledger = new TestFailureLedger();

  /** Two edits and their checks, with only the second one left to read. */
  const editTwice = async (watch: WorkspaceProjects): Promise<void> => {
    for (let count = 0; count < 2; ++count) {
      watch.edit("a");
      watch.take();
      await watch.cycle(["a"]);
      await watch.watch.settle();
    }
  };
  /** The checks of one cycle that reaches these projects. */
  const checks = async (
    watch: WorkspaceProjects,
    names: string[] = ["a"],
  ): Promise<string[]> => {
    watch.take();
    await watch.cycle(names);
    await watch.watch.settle();
    return watch.take().filter((line) => line.includes(" check "));
  };

  // 1.
  const losses: {
    name: string;
    refusals: string[];
    act?: (watch: WorkspaceProjects) => void;
    told: string[];
    complete: boolean;
  }[] = [
    { name: "nothing was lost", refusals: [], told: [], complete: true },
    {
      name: "an input nobody can watch",
      refusals: [],
      act: (watch) =>
        watch.hearing("a").onProjectInputWatchUnavailable!(["docs"]),
      told: ['unavailable ["docs"]'],
      complete: false,
    },
    {
      name: "a report the watch refused",
      refusals: ["a refresh true"],
      told: ["error a: refused"],
      complete: false,
    },
    {
      name: "imports the watch refused",
      refusals: ["a follow"],
      told: ["error a: refused"],
      complete: false,
    },
  ];
  for (const { name, refusals, act, told, complete } of losses)
    await ledger.rowAsync(name, async () => {
      const watch = openWorkspaceProjects(root, "resident", {}, {}, refusals);
      await watch.cycle(["a"]);
      await watch.watch.settle();
      act?.(watch);
      assert.deepEqual(
        watch.take().filter((line) => /^(error|unavailable) /.test(line)),
        told,
      );
      await editTwice(watch);
      assert.equal(
        watch.take().find((line) => line.startsWith("a check")),
        `a check ${JSON.stringify(
          complete
            ? { changed: ["index.ts"], complete }
            : { invalidate: true, changed: ["index.ts"] },
        )}`,
      );
      assert.deepEqual(
        await checks(watch),
        complete ? [] : ['a check {"invalidate":true}'],
        "the old result stands only for a watch that missed nothing",
      );
    });
  await ledger.rowAsync(
    // The watch that opens after its check, before resident checks follow.
    "a late registration that was refused",
    async () => {
      const refusals = ["a refresh false"];
      const watch = openWorkspaceProjects(root, "resident", {}, {}, refusals);
      watch.watch.checks()(watch.config("consumer"), [watch.config("a")]);
      await watch.watch.settle();
      assert.equal(watch.take().at(-1), "error a: refused");
      await editTwice(watch);
      assert.equal(
        watch.take().find((line) => line.startsWith("a check")),
        'a check {"invalidate":true,"changed":["index.ts"]}',
      );
    },
  );

  // 2.
  await ledger.rowAsync("lost plugins of one project", async () => {
    const watch = openWorkspaceProjects(root, "resident");
    await checks(watch, ["a", "b"]);
    const a = watch.hearing("a");
    a.onError(watch.config("a"), new Error("lost plugin"), true);
    a.onError(watch.config("a"), new Error("lost source"));
    for (let turn = 0; turn < 2; ++turn) {
      watch.edit("b");
      assert.deepEqual(await checks(watch, ["a", "b"]), [
        'a check {"reload":true}',
        'b check {"changed":["index.ts"],"complete":true}',
      ]);
    }
    await watch.watch.close();
  });

  // 3.
  await ledger.rowAsync("a project whose watches stand again", async () => {
    const watch = openWorkspaceProjects(root, "resident");
    await checks(watch);
    const hearing = watch.hearing("a");
    hearing.onError(watch.config("a"), new Error("lost source"));
    assert.deepEqual(await checks(watch), ['a check {"invalidate":true}']);
    hearing.onCovered!();
    assert.deepEqual(await checks(watch), ['a check {"invalidate":true}']);
    assert.deepEqual(
      await checks(watch),
      [],
      "a recovered project kept its loss",
    );
    watch.edit("a");
    assert.deepEqual(await checks(watch), [
      'a check {"changed":["index.ts"],"complete":true}',
    ]);
    await watch.watch.close();
  });
  await ledger.rowAsync("a recovery whose whole check fails", async () => {
    const watch = openWorkspaceProjects(root, "resident", {
      a: [{}, { throws: true }],
    });
    assert.deepEqual(await checks(watch), ["a check {}"]);
    const hearing = watch.hearing("a");
    hearing.onError(watch.config("a"), new Error("lost source"));
    hearing.onCovered!();
    assert.deepEqual(await checks(watch), ['a check {"invalidate":true}']);
    assert.deepEqual(await checks(watch), ['a check {"reload":true}']);
    assert.deepEqual(await checks(watch), []);
    await watch.watch.close();
  });

  // 4.
  await ledger.rowAsync("a watch that compares its inputs", async () => {
    const watch = openWorkspaceProjects(root, "resident");
    await checks(watch);
    const lost = new Error("lost plugin");
    watch.hearing("a").onError(watch.config("a"), lost, true);
    watch.compares.set("a", true);
    assert.deepEqual(await checks(watch), [], "nothing moved");
    watch.edit("a");
    assert.deepEqual(await checks(watch), [
      'a check {"changed":["index.ts"],"complete":true}',
    ]);
    assert.deepEqual(await checks(watch), []);
    watch.compares.set("a", false);
    for (let turn = 0; turn < 2; ++turn)
      assert.deepEqual(await checks(watch), ['a check {"reload":true}']);
    await watch.watch.close();
  });
  ledger.throwIfFailed("a delegated project trusted a watch that lost a part");
}
