import assert from "node:assert/strict";
import fs from "node:fs";

import { authorWorkspaceEmits } from "../../internal/authorWorkspaceEmits";

/**
 * Verifies a cycle that planned its emit twice asks for another one when the
 * workspace changed between the two plans.
 *
 * The compile can find a source its listing missed, so the cycle plans again
 * and reads the workspace once before and once after it. Outputs planned over
 * two states belong to neither (samchon/ttsc#2506).
 *
 * 1. Let the listing miss a source of a package: the compile finds it, the
 *    package's host writes it, and no other cycle is asked for.
 * 2. Edit the workspace manifest during that compile: one more cycle is asked for.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the compiler, the host and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations The request follows from the authored edit of a manifest that both plans read.
 * @evidence contracts/testing.md#distinguishing-cases The same two plans with and without the edit between them.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_asks_for_another_cycle_when_its_plans_disagree(): Promise<void> {
  const watch = authorWorkspaceEmits();
  const { at, engine, entry, seen, state, steps } = watch;
  try {
    state.program = [engine, entry];
    state.listed = [entry];
    for (const edited of [undefined, "# edited\n"]) {
      state.whileCompiling = () => {
        if (edited !== undefined)
          fs.appendFileSync(at("pnpm-workspace.yaml"), edited);
      };
      seen.stale = 0;
      assert.deepEqual(await steps({ changed: [entry], reload: true }), [
        "list",
        "compile",
        "load engine",
        "host engine",
      ]);
      assert.equal(seen.stale, edited === undefined ? 0 : 1, `edit: ${edited}`);
    }
  } finally {
    await watch.close();
  }
}
