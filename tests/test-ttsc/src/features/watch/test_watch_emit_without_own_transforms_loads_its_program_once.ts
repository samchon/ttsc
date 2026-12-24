import assert from "node:assert/strict";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies that a watched workspace project without transforms of its own is
 * loaded once for a save, by the compile that writes its outputs.
 *
 * Such a project was listed before every compile, a second load of the whole
 * Program for an edit of one line (samchon/ttsc#2470). The compile itself
 * reports the same files, but only after it wrote its outputs.
 *
 * 1. Build and edit: one listing in all, one compile a save.
 * 2. Cut the compile's report: the next save lists.
 * 3. Let a source of a package without transforms join: its project is loaded
 *    once, and every save is one compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the compiler and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Every run and load follows from the authored packages and the files each compile reports.
 * @evidence contracts/testing.md#distinguishing-cases A stable Program, a cut report, and a joined source that no transform waits for; one that a transform waits for belongs to test_watch_emit_hands_a_joined_source_to_its_packages_host.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_without_own_transforms_loads_its_program_once(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { entry, seen, state, steps, view } = watch;
  try {
    // 1. The compile's own report spares every later listing.
    assert.deepEqual(await steps(), ["list", "compile"]);
    assert.deepEqual(await steps(), ["compile"]);
    assert.equal(seen.kept, true);

    // 2. An unproved list stands for nothing.
    state.compile = { reports: false, status: 1 };
    assert.deepEqual(await steps(), ["compile"]);
    state.compile = { reports: true, status: 0 };
    assert.deepEqual(await steps(), ["list", "compile"]);

    // 3. A package without transforms needs no host.
    state.program = [view, entry];
    assert.deepEqual(await steps(), ["compile", "load view"]);
    assert.deepEqual(await steps(), ["compile"]);
  } finally {
    await watch.close();
  }
}
