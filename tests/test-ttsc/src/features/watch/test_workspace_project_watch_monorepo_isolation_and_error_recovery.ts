import assert from "node:assert/strict";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { openWorkspaceProjects } from "../../internal/openWorkspaceProjects";

/**
 * Verifies what happens to one delegated project loads that project again and
 * leaves its neighbour alone.
 *
 * Every package of a monorepo has its own config and lint rules. A reload that
 * reached all of them would cost one Program each for an edit of one file, and
 * a check that threw must never be answered with the result before it.
 *
 * 1. Check two packages: each has its own directory, config and session. Edit the
 *    lint config of one: that one loads again, and the other runs nothing.
 * 2. Refuse the watch of one: it loads its Program again in every cycle and
 *    selects its execution once more, and the other repeats its result.
 * 3. Let a check throw: the next cycle checks again without an event, and so does
 *    the one after it, which recovers. Each loads everything.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch runs whole cycles over supplied sessions and watches, and every call it makes on them is recorded in order.
 * @evidence contracts/testing.md#independent-expectations The case causes each event itself, so it knows which package has to load again and which may repeat its result.
 * @evidence contracts/testing.md#distinguishing-cases In every row the affected package stands beside one that nothing happened to. A config edit, a refused watch and a thrown check are told apart by the delta the session receives.
 * @evidence contracts/testing.md#execution-ownership The unit supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_workspace_project_watch_monorepo_isolation_and_error_recovery(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-monorepo-isolation-"),
  );
  const ledger = new TestFailureLedger();
  type Watch = ReturnType<typeof openWorkspaceProjects>;
  /** Run one settled cycle over both packages, and tell which checks ran. */
  const checks = async (watch: Watch, status = 0): Promise<string[]> => {
    watch.take();
    const result = await watch.cycle(["b", "c"]);
    assert.equal(result.status, status, result.stderr);
    if (status !== 0) assert.match(result.stderr, /refused/);
    await watch.watch.settle();
    return watch.take().filter((line) => line.includes(" check"));
  };
  const editLintConfig = (watch: Watch): void =>
    watch.hearing("b").onInputChange({
      kind: "config",
      path: path.join(root, "b", "lint.config.ts"),
    });

  await ledger.rowAsync("an edited lint config", async () => {
    const watch = openWorkspaceProjects(root, "resident");
    assert.deepEqual(await checks(watch), ["b check {}", "c check {}"]);
    assert.deepEqual(
      watch.asked.map(({ cwd, tsconfig }) => [cwd, tsconfig]),
      ["b", "c"].map((name) => [path.join(root, name), watch.config(name)]),
    );
    editLintConfig(watch);
    assert.deepEqual(watch.take(), ["change"]);
    assert.deepEqual(await checks(watch), ['b check {"reload":true}']);
    await watch.watch.close();
    assert.deepEqual(watch.take().sort(), [
      "b close",
      "b leave",
      "c close",
      "c leave",
    ]);
  });

  // A watch that refused once may have missed a change, so the stored result
  // does not stand (samchon/ttsc#2991).
  await ledger.rowAsync("a refused watch", async () => {
    const watch = openWorkspaceProjects(root, "resident", {}, {}, [
      "c refresh false",
    ]);
    await watch.cycle(["b", "c"]);
    await watch.watch.settle();
    const first = watch.take();
    assert.deepEqual(
      first.filter((line) => line.startsWith("error")),
      ["error c: refused"],
    );
    assert.deepEqual(
      first.filter((line) => line.includes(" check")),
      ["b check {}", 'c check {"invalidate":true}'],
    );
    assert.deepEqual(await checks(watch), ['c check {"reload":true}']);
    editLintConfig(watch);
    assert.deepEqual(await checks(watch), [
      'b check {"reload":true}',
      'c check {"invalidate":true}',
    ]);
    await watch.watch.close();
  });

  await ledger.rowAsync("a check that throws", async () => {
    const watch = openWorkspaceProjects(root, "resident", {
      b: [{}, { throws: true }, { throws: true }, { stdout: "b ok\n" }],
    });
    await checks(watch);
    watch.edit("b");
    assert.deepEqual(await checks(watch, 2), [
      'b check {"changed":["index.ts"],"complete":true}',
    ]);
    // No event follows, and the result before the throw is not repeated.
    assert.deepEqual(await checks(watch, 2), ['b check {"reload":true}']);
    assert.deepEqual(await checks(watch), ['b check {"reload":true}']);
    assert.match((await watch.cycle(["b", "c"])).stdout, /b ok/);
    await watch.watch.close();
  });
  ledger.throwIfFailed("a package spoke for its neighbour");
}
