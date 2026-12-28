import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeTrash } from "../../../../../packages/ttsc/src/internal/RuntimeTrash";
import { waitFor } from "../../../../utils/src/internal/waitFor";

/**
 * Verifies a run directory is retired by one rename and its files are deleted
 * later, by a drain that stops on request.
 *
 * Removing a compiled run's thousands of files before the launcher exited held
 * the terminal for up to twenty-six seconds (samchon/ttsc#1859). Retiring
 * renames the directory into the trash beside it; a later launcher deletes the
 * trash while its own program runs.
 *
 * 1. Retire a populated run directory and a missing one.
 * 2. Drain the trash to completion.
 * 3. Stop one drain at once and one at its first directory, then let another one
 *    finish what they left.
 * 4. End drains at a limit: assert each takes a few of the oldest trees until the
 *    trash is within it (samchon/ttsc#2863).
 * 5. Put a file and a link among the trees, and then a file where the trash
 *    belongs. Neither is followed. Refuse a change before and after the trash
 *    was made.
 *
 * @evidence contracts/testing.md#behavioral-verification The production namespace renames and deletes a real tree; the run index's entries and the trash's presence are observed directly.
 * @evidence contracts/testing.md#independent-expectations The authored tree's directories and files determine what must leave the run index and what the drain must delete.
 * @evidence contracts/testing.md#distinguishing-cases A populated directory, a missing directory, a drain run to completion and drains stopped before and during their walk followed by another drain, a stray file, a link out of the trash, a file at the trash's name and a refused change separate retirement, refusal and deletion.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; the test owns its temporary tree and removes it in finally.
 */
export async function test_runtimetrash_retires_by_rename_and_drains_until_stopped(): Promise<void> {
  const runs = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-trash-"));
  const populate = (name: string): string => {
    const run = path.join(runs, name);
    // One file more than a batch of removals holds, in two directories.
    for (const name of ["d0", "d1"]) {
      const directory = path.join(run, "fs", name);
      fs.mkdirSync(directory, { recursive: true });
      for (let file = 0; file < 9; ++file)
        fs.writeFileSync(path.join(directory, `f${file}.js`), "output");
    }
    return run;
  };
  const trash = path.join(runs, RuntimeTrash.DIRNAME);
  const drained = (what: string): Promise<void> =>
    waitFor(() => !fs.existsSync(trash), what, { turns: 300 });
  try {
    const run = populate("run-1");
    assert.equal(RuntimeTrash.retire(run, runs), true);
    assert.deepEqual(fs.readdirSync(runs), [RuntimeTrash.DIRNAME]);
    assert.equal(fs.readdirSync(trash).length, 1);
    assert.equal(
      RuntimeTrash.retire(path.join(runs, "absent"), runs),
      false,
      "a directory that cannot be renamed stays the caller's",
    );

    RuntimeTrash.drain(runs);
    await drained("the drain deletes everything");

    assert.equal(RuntimeTrash.retire(populate("run-2"), runs), true);
    // A drain asks before every directory and every batch, so its questions
    // show what it did after its end.
    const asked = { early: 0, midway: 0 };
    RuntimeTrash.drain(runs, () => {
      ++asked.early;
      return true;
    })();
    await new Promise<void>((resolve) => {
      const stop = RuntimeTrash.drain(runs, () => {
        ++asked.midway;
        stop();
        resolve();
        return true;
      });
    });
    RuntimeTrash.drain(runs);
    await drained("a later drain finishes the work");
    assert.deepEqual(asked, { early: 0, midway: 1 });

    // 4. A drain asked to end at a limit takes the oldest trees, a few at a
    // time, and none once the trash is within the limit.
    const fill = (from: number, to: number): string[] => {
      const names: string[] = [];
      for (let time = from; time <= to; ++time) {
        names.push(`${time}-1-tree`);
        fs.mkdirSync(path.join(trash, names.at(-1)!), { recursive: true });
        fs.writeFileSync(path.join(trash, names.at(-1)!, "a.js"), "output");
      }
      return names;
    };
    const trees = fill(10, 17);
    for (const [limit, left] of [
      [2, trees.slice(4)],
      [2, trees.slice(6)],
      [2, trees.slice(6)],
    ] as const) {
      await RuntimeTrash.drain(runs)(limit);
      assert.deepEqual(fs.readdirSync(trash).sort(), left);
    }
    // The end of the caller itself waits for no limit.
    const stop = RuntimeTrash.drain(runs);
    void stop(0);
    await stop();
    assert.deepEqual(fs.readdirSync(trash).sort(), trees.slice(6));

    // 5. What is no tree is removed itself, never what a link leads to.
    const outside = path.join(runs, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "kept"), "kept");
    fs.symlinkSync(outside, path.join(trash, "0-link"), "junction");
    fs.writeFileSync(path.join(trash, "0-file"), "stray");
    await RuntimeTrash.drain(runs, () => false)(0);
    assert.equal(fs.readdirSync(trash).length, 4, "a refused drain");
    RuntimeTrash.drain(runs);
    await drained("a drain removes what is no tree");
    assert.deepEqual(fs.readdirSync(outside), ["kept"]);

    const last = populate("run-3");
    for (const answers of [[false], [true, false]]) {
      const asked: string[] = [];
      assert.equal(
        RuntimeTrash.retire(last, runs, (directory) => {
          asked.push(directory);
          return answers[asked.length - 1]!;
        }),
        false,
      );
      assert.deepEqual(
        asked,
        answers.map(() => trash),
      );
      assert.equal(fs.existsSync(trash), answers.length === 2);
    }
    fs.rmdirSync(trash);
    fs.writeFileSync(trash, "file");
    assert.equal(RuntimeTrash.retire(last, runs), false);
    await RuntimeTrash.drain(runs)(0);
    assert.equal(fs.readFileSync(trash, "utf8"), "file");
    assert.deepEqual(fs.readdirSync(last), ["fs"]);
  } finally {
    fs.rmSync(runs, { recursive: true, force: true });
  }
}
