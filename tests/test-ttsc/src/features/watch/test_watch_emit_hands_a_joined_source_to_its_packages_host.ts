import assert from "node:assert/strict";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies a source of a package with a transform is written by that package's
 * host from the cycle it joins to the one it leaves.
 *
 * The project has no transform of its own. A compiler can stop printing the
 * list before it names the new source (#3532).
 *
 * 1. Add the source. The host rewrites the output and owns the next save.
 * 2. Remove it. The host exits and the compiler starts with fresh state.
 * 3. Cut a failed report at the old last path. A listing finds the source.
 * 4. Count a complete failed report. The next save needs only the host.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the compiler, the host and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Only the engine package has a transform. Either a separate listing or an explicit count establishes membership after failure. The host emits distinct output.
 * @evidence contracts/testing.md#distinguishing-cases A source joins, stays and leaves. A cut report and a counted report after failure require different numbers of compiler runs and the same next writer.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns both temporary workspaces. No compiler, host or plugin build starts.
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
    state.listed = [entry, engine];
    state.compile = { reports: true, status: 1 };
    assert.deepEqual(
      await steps(),
      ["compile", "list"],
      "a failed compiler hid a joining source",
    );
    state.program = state.listed;
    state.listed = undefined;
    state.compile = { reports: true, status: 0 };
    assert.deepEqual(await steps(), ["load engine", "host engine"]);
  } finally {
    await watch.close();
  }

  // 4.
  const counted = authorWorkspaceEmits();
  try {
    assert.deepEqual(await counted.steps(), ["list", "compile"]);
    counted.state.program = [counted.entry, counted.engine];
    counted.state.counted = true;
    counted.state.compile = { reports: true, status: 1 };
    assert.deepEqual(await counted.steps(), ["compile"]);
    counted.state.counted = false;
    counted.state.compile = { reports: true, status: 0 };
    assert.deepEqual(await counted.steps(), ["load engine", "host engine"]);
  } finally {
    await counted.close();
  }
}
