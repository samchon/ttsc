import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runSingleFileEmit } from "../../../../../packages/ttsc/src/compiler/internal/runSingleFileEmit";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a single-file emit removes its private folder when the handoff of
 * the watch inputs fails.
 *
 * The folder is created before the handoff, which can wait for a watch. A
 * failure there must still reach the end of the emit, or each failed build
 * leaves a folder behind.
 *
 * 1. Start an asynchronous emit and let its handoff wait. Its folder must stay.
 * 2. Refuse the handoff. The emit must fail with this reason and remove its folder
 *    once.
 * 3. Return a promise to the synchronous emit. It must refuse the promise and
 *    remove its folder once.
 *
 * @evidence contracts/testing.md#behavioral-verification Both entries of the emit run over a real project and create a real folder. The case removes the folder that the emit hands to it.
 * @evidence contracts/testing.md#independent-expectations The authored reason and the documented rule for synchronous handlers name the two failures. One emit owns one folder, so one removal is due.
 * @evidence contracts/testing.md#distinguishing-cases A removal while the handoff waits, no removal, a second one and a removal of a folder that is not there all fail. `test_single_file_emit_answers_with_the_output_of_that_file` covers finished builds and the removal without a caller's own.
 * @evidence contracts/testing.md#execution-ownership The case owns one project. The handoff fails before the compile, so no process starts. It reads only the folder of its own emit, never the shared temporary folder.
 */
export async function test_single_file_publication_failure_releases_private_output(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["main.ts"]}',
      "main.ts": "export const value = 1;\n",
    }),
  );
  const failure = new Error("single-file watch registration refused");
  const prepare = () => {
    const removed: string[] = [];
    return {
      removed,
      options: {
        binary: process.execPath,
        cwd: root,
        edges: {
          remove: (folder: string): void => {
            assert.equal(fs.statSync(folder).isDirectory(), true);
            fs.rmSync(folder, { recursive: true });
            removed.push(path.basename(folder));
          },
        },
        file: "main.ts",
        plugins: false as const,
      },
    };
  };
  const removedOnce = (removed: string[]): void => {
    assert.equal(removed.length, 1);
    assert.match(removed[0]!, /^ttsc-single-file-/);
  };
  const failures = new TestFailureLedger();

  await failures.rowAsync("an asynchronous handoff is refused", async () => {
    const { options, removed } = prepare();
    const publication = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const operation = runSingleFileEmit.async({
      ...options,
      onProjectInputs: () => {
        started.resolve();
        return publication.promise;
      },
    });
    // 1. An emit that ends before its handoff rejects or answers here.
    const ended = operation.then(
      () => assert.fail("the emit ended without its handoff"),
      (error: unknown) => assert.equal(error, failure),
    );
    await Promise.race([started.promise, ended]);
    assert.deepEqual(removed, []);

    // 2.
    publication.reject(failure);
    await ended;
    removedOnce(removed);
  });

  // 3.
  failures.row("a synchronous emit gets a promise", () => {
    const { options, removed } = prepare();
    assert.throws(
      () =>
        runSingleFileEmit({
          ...options,
          onProjectInputs: () => {
            assert.deepEqual(removed, []);
            return Promise.reject(failure);
          },
        }),
      /asynchronous build entry/,
    );
    removedOnce(removed);
  });
  failures.throwIfFailed("a refused handoff left the folder of its emit");
}
