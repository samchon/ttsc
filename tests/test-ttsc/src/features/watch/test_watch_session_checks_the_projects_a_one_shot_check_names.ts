import assert from "node:assert/strict";

import { authorWatchHosts } from "../../internal/authorWatchHosts";

/**
 * Verifies the watch checks a workspace project that a check run once names, as
 * it does for a resident host.
 *
 * A check host leaves the packages it does not own to the watch. One that ran
 * once can only say so in the report it was asked for, and a watch that asks
 * for none passes with those packages unchecked.
 *
 * 1. Run a check host that never stays, and one whose transport broke: each is
 *    asked for its report, and the project it names is checked and decides the
 *    status.
 * 2. Run one that never leaves a project to the watch: it is asked for no report,
 *    and nothing else is checked.
 * 3. Emit: nothing is written while the named project fails, and the emit follows
 *    once it passes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session runs one whole cycle for each host; the host's command and the check of the other project are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations The checked project is the one the authored report names, and its failing status must reach the result.
 * @evidence contracts/testing.md#distinguishing-cases A host without residency, one that fell back from it, and one that never delegates.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no host, compiler or plugin build starts.
 */
export async function test_watch_session_checks_the_projects_a_one_shot_check_names(): Promise<void> {
  const { lint, log, open, reported, sibling, sources } = authorWatchHosts();
  for (const [residentCheck, workspaceProjectChecks] of [
    // 1.
    [false, true],
    [true, true],
    // 2.
    [false, false],
  ] as const) {
    const name = `resident: ${residentCheck}, delegates: ${workspaceProjectChecks}`;
    const watch = open([
      {
        ...lint,
        capabilities: {
          ...lint.capabilities,
          checkObservations: true,
          residentCheck,
          workspaceProjectChecks: workspaceProjectChecks || undefined,
        },
      },
    ]);
    const checked: (readonly string[])[] = [];
    try {
      watch.answer("lint", new Error("pipe closed"));
      const { status } = await watch.cycle(
        {},
        {
          checkWorkspaceProjectsAsync: async (_consumer, configs) => {
            checked.push(configs);
            return { diagnostics: [], status: 1, stderr: "", stdout: "" };
          },
        },
      );
      assert.equal(
        log.at(-1),
        `lint runs check${workspaceProjectChecks ? " observed" : ""}`,
      );
      assert.deepEqual(
        checked,
        workspaceProjectChecks ? [[sibling]] : [],
        name,
      );
      assert.equal(status, workspaceProjectChecks ? 1 : 0, name);
    } finally {
      await watch.session.close();
    }
  }

  // 3.
  const watch = open([lint]);
  try {
    const answer = { ...reported, workspaceConfigs: [sibling] };
    watch.answer("lint", answer, answer);
    const emit = (delegated: number, change: { changed?: string[] }) =>
      watch.cycle(change, {
        checkWorkspaceProjectsAsync: async () => ({
          diagnostics: [],
          status: delegated,
          stderr: "",
          stdout: "",
        }),
        emit: true,
      });
    assert.equal((await emit(4, {})).status, 4);
    assert.deepEqual(log, ["load", "lint starts check-serve", "lint {}"]);
    assert.equal((await emit(0, { changed: [sources[0]] })).status, 0);
    assert.equal(log[0], 'lint {"changed":["a.ts"]}');
    assert.notEqual(log.length, 1, "nothing was emitted");
  } finally {
    await watch.session.close();
  }
}
