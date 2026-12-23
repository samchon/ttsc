import assert from "node:assert/strict";
import fs from "node:fs";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies a certified edit of a known source keeps which package owns each
 * source, and any other change decides it again.
 *
 * Deciding walks every package of the workspace (samchon/ttsc#2716). The text
 * of a source moves no owner, so a config that leaves or returns unreported
 * tells here whether the walk was made.
 *
 * 1. Remove the config of a package, and certify an edit: its host still writes.
 *    Lose the Program: the package owns nothing any more, and the compiler
 *    writes.
 * 2. Put the config back, and certify an edit: the compiler still writes. Edit
 *    without vouching for it: the package is loaded, and its host writes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the compiler, the host and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Who writes follows from the config that lay there when the owners were decided last.
 * @evidence contracts/testing.md#distinguishing-cases A certified edit beside a lost Program and beside an uncertified edit, for a config that left and one that returned.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_keeps_the_owners_of_its_sources_for_a_certified_edit(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { at, certified, engine, entry, state, steps } = watch;
  try {
    state.program = [engine, entry];
    assert.deepEqual(await steps(), ["list", "load engine", "host engine"]);
    assert.deepEqual(await steps(), ["host engine"]);

    // 1.
    const config = at("packages", "engine", "tsconfig.json");
    fs.rmSync(config);
    assert.deepEqual(await steps(certified), ["host engine"]);
    assert.deepEqual(await steps({ ...certified, invalidate: true }), [
      "list",
      "compile",
    ]);

    // 2.
    fs.writeFileSync(config, "{}");
    assert.deepEqual(await steps(certified), ["compile"]);
    assert.deepEqual(await steps(), ["load engine", "host engine"]);
  } finally {
    await watch.close();
  }
}
