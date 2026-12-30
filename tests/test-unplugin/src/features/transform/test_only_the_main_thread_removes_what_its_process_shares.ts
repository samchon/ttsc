import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ExitRemoval } from "../../../../../packages/unplugin/src/core/transform/utils/ExitRemoval";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the directories of a process are removed at the exit of its main
 * thread, and by no other thread.
 *
 * All threads of a process share these directories. Node runs the `exit`
 * listeners of a worker when its thread ends, while others still use them
 * (samchon/ttsc#3932).
 *
 * 1. Register a directory twice whose removal throws, and one after it.
 * 2. Play the exit of a main thread and of a worker, and compare what remains.
 *
 * @evidence contracts/testing.md#behavioral-verification The production registry removes real directories.
 * @evidence contracts/testing.md#independent-expectations The names that remain are written by hand. A refused removal leaves its directory.
 * @evidence contracts/testing.md#distinguishing-cases The same registrations end under a main thread and under a worker. A removal that throws comes before one that has to succeed, and a directory registered twice is removed once.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. The thread and its exit are supplied. A real worker is owned by test_the_end_of_a_worker_keeps_the_probes_of_its_process.
 */
export function test_only_the_main_thread_removes_what_its_process_shares(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsc-exit-removal-");
  for (const main of [true, false])
    ledger.row(main ? "the main thread" : "a worker thread", () => {
      const listeners: (() => void)[] = [];
      const register = ExitRemoval.open({
        main,
        onExit: (listener) => void listeners.push(listener),
      });
      const folder = path.join(root, `main-${main}`);
      const [refused, tree] = ["refused", "tree"].map((name) =>
        path.join(folder, name),
      ) as [string, string];
      for (const directory of [refused, tree])
        fs.mkdirSync(path.join(directory, "nested"), { recursive: true });
      const removals: string[] = [];
      const refuse = (directory: string): void => {
        removals.push(directory);
        throw new Error("the removal is refused");
      };
      register(refused, refuse);
      register(refused, refuse);
      register(tree);
      assert.deepEqual(fs.readdirSync(folder).sort(), ["refused", "tree"]);
      assert.equal(listeners.length, main ? 1 : 0);
      for (const listener of listeners) listener();
      assert.deepEqual(removals, main ? [refused] : []);
      assert.deepEqual(
        fs.readdirSync(folder).sort(),
        main ? ["refused"] : ["refused", "tree"],
      );
    });
  ledger.throwIfFailed("the removal of a directory of the process");
}
