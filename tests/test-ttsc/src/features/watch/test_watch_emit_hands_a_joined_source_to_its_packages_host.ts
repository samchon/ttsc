import assert from "node:assert/strict";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies a source of a package with a transform is written by that package's
 * host from the cycle it joins to the one it leaves.
 *
 * The project itself has no transform, so the compiler wrote its outputs until
 * then. Only the compile's own report tells that a source joined, after it was
 * written without its transform.
 *
 * 1. Let the source join: the report finds it, and the host writes the outputs
 *    again in the same cycle. The next save asks that host alone.
 * 2. Let it leave: the host answers once more, then the compiler takes over
 *    without its former state, and the host ends.
 * 3. Fail the compile that a source joins: it wrote nothing to replace, so the
 *    next save asks the host at once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the compiler, the host and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Every run follows from the authored packages and the files each compile reports, and the host's output differs from the compiler's.
 * @evidence contracts/testing.md#distinguishing-cases A joined, a stable and a left source, and a passed and a failed compile that finds it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_hands_a_joined_source_to_its_packages_host(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { engine, entry, save, seen, state, steps } = watch;
  try {
    assert.deepEqual(await steps(), ["list", "compile"]);

    // 1.
    state.program = [engine, entry];
    const joined = await save();
    assert.deepEqual(joined.steps, ["compile", "load engine", "host engine"]);
    assert.equal(joined.stdout, "transformed\n");
    assert.deepEqual(await steps(), ["host engine"]);

    // 2.
    state.program = [entry];
    assert.deepEqual(await steps(), ["host engine"]);
    assert.equal(seen.ended, false);
    assert.deepEqual(await steps(), ["compile"]);
    assert.equal(seen.kept, false, "the host wrote the outputs since");
    assert.equal(seen.ended, true, "nobody needs the host's Program any more");

    // 3.
    state.program = [engine, entry];
    state.compile = { reports: true, status: 1 };
    assert.deepEqual(await steps(), ["compile"]);
    state.compile = { reports: true, status: 0 };
    assert.deepEqual(await steps(), ["load engine", "host engine"]);
  } finally {
    await watch.close();
  }
}
