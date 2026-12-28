import assert from "node:assert/strict";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import {
  type WorkspaceProjects,
  openWorkspaceProjects,
} from "../../internal/openWorkspaceProjects";

/**
 * Verifies the questions of a delegated project's watch reach its session only
 * while that session made the last check.
 *
 * The watch asks whether new files join the Program, whether a repeated rewrite
 * matters, and where unresolved imports are searched. The hosts of a session
 * answer for the state they checked last. A check that ran once in their place
 * read a state they never heard of.
 *
 * 1. Check a project through its session: each question reaches it, and the watch
 *    gets its answer.
 * 2. Check it once without the session: no question reaches it, and the watch is
 *    told that nothing is known. The next check of the session lets it answer
 *    again.
 * 3. Check a project that has no session: nothing is known.
 *
 * @evidence contracts/testing.md#behavioral-verification The real WorkspaceProjectWatch answers the callbacks that it gave to its watch. The transcript shows what reached the session.
 * @evidence contracts/testing.md#independent-expectations The supplied session answers with literals that no other part returns.
 * @evidence contracts/testing.md#distinguishing-cases One session is asked before a check that passed it by, after it and after its own next check, so an answer that is never or always withheld fails.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_a_delegated_project_asks_only_a_session_that_checked_it_last(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-questions-"),
  );
  const ledger = new TestFailureLedger();
  const asks = async (
    watch: WorkspaceProjects,
    answers: boolean,
  ): Promise<void> => {
    watch.take();
    const hearing = watch.hearing("a");
    assert.deepEqual(
      [
        await hearing.onMembershipCandidates!(["new.ts"]),
        await hearing.onRepeatedRewrite!("index.ts"),
        await hearing.onUnresolvedLookups!(),
      ],
      answers
        ? ["moved", "moved", { files: [], lines: [] }]
        : ["unknown", "unknown", undefined],
    );
    assert.deepEqual(
      watch.take(),
      answers
        ? ['a membership ["new.ts"]', "a judges index.ts", "a lookups"]
        : [],
    );
  };

  const watch = openWorkspaceProjects(root, "resident");
  await watch.cycle(["a"]);
  await watch.watch.settle();
  await ledger.rowAsync("its session made the last check", () =>
    asks(watch, true),
  );
  watch.edit("a");
  watch.watch.checks()(watch.config("consumer"), [watch.config("a")]);
  await ledger.rowAsync("a check passed its session by", () =>
    asks(watch, false),
  );
  watch.edit("a");
  await watch.cycle(["a"]);
  await ledger.rowAsync("its session checked it again", () =>
    asks(watch, true),
  );

  const alone = openWorkspaceProjects(root, "one-shot");
  await alone.cycle(["a"]);
  await alone.watch.settle();
  await ledger.rowAsync("a project without a session", () =>
    asks(alone, false),
  );
  ledger.throwIfFailed("a question reached a session with an old state");
}
