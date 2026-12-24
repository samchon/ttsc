import assert from "node:assert/strict";

import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { rootResultStands } from "../../../../../packages/ttsc/src/compiler/internal/build/rootResultStands";

/**
 * Verifies a watch cycle repeats the root project's last result only when
 * nothing but a delegated project changed and its outputs are current.
 *
 * Repeating too little re-emits the root for every edit of a sibling project;
 * repeating too much leaves stale outputs or diagnostics on the screen.
 *
 * 1. Change a delegated project only: a check, current outputs and a failed check
 *    are repeated.
 * 2. Do the same after an interrupted emit, under another selection and in a first
 *    cycle: nothing is repeated.
 * 3. Edit a file of the root: its result is not repeated.
 *
 * @evidence contracts/testing.md#behavioral-verification The production predicate decides each authored cycle.
 * @evidence contracts/testing.md#independent-expectations Every row states its own answer, which follows from what the change and the last cycle mean.
 * @evidence contracts/testing.md#distinguishing-cases Check and emit cycles, a written, a failed and an interrupted emit, an earlier selection, an edit of the root and a first cycle are separate rows.
 * @evidence contracts/testing.md#execution-ownership A pure call per row; nothing is started or written.
 */
export function test_watch_repeats_the_root_result_only_while_it_stands(): void {
  const root = (status: number, emitted: boolean, generation = 1) => ({
    emitted,
    generation,
    result: { diagnostics: [], status, stderr: "", stdout: "" },
  });
  const decide = (
    emits: boolean,
    last: ReturnType<typeof root> | undefined,
    change: ResidentCheckWatchChange = { delegated: true },
  ) => rootResultStands({ change, emits, generation: 1, root: last });

  assert.equal(decide(false, root(0, false)), true, "a check");
  assert.equal(decide(true, root(0, true)), true, "current outputs");
  assert.equal(decide(true, root(2, false)), true, "a failed check");
  assert.equal(decide(true, root(0, false)), false, "an interrupted emit");
  assert.equal(decide(true, root(0, true, 0)), false, "another selection");
  assert.equal(decide(false, undefined), false, "a first cycle");
  assert.equal(
    decide(true, root(0, true), { changed: ["a.ts"] }),
    false,
    "an edit of the root",
  );
}
