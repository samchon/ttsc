import assert from "node:assert/strict";

import { DescriptorEmitIndependence } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DescriptorEmitIndependence";
import { withinTimeLimit } from "../../../../utils/src/internal/withinTimeLimit";

/**
 * Verifies the comparison of two emits reads a long run of blanks behind a
 * source-map comment once.
 *
 * Two neighboring quantifiers that both accept a blank divide a run of blanks at
 * every place of it before they refuse the text, so the time grew with the
 * square of the run.
 *
 * 1. Put a million blanks between the comment and a line that runs. Equal texts
 *    hold.
 * 2. Change that line in one of them. They differ, so nothing behind the comment
 *    was dropped.
 *
 * @evidence contracts/testing.md#behavioral-verification The production comparison returns its verdict for authored emits.
 * @evidence contracts/testing.md#independent-expectations A comment that a line of code follows is no trailing one, so the whole texts decide.
 * @evidence contracts/testing.md#distinguishing-cases Both verdicts read the same run of blanks and differ in the letter behind it.
 * @evidence contracts/testing.md#execution-ownership An in-process unit without a compiler; the limit only interrupts a reading that does not end.
 */
export function test_a_long_blank_run_behind_a_source_map_comment_is_read_once(): void {
  const comment = `//# sourceMappingURL=a.map${" ".repeat(1_000_000)}\n`;
  const holds = (alone: string): boolean =>
    withinTimeLimit(() =>
      DescriptorEmitIndependence.holds(
        new Map([["a.ts", `${comment}x;\n`]]),
        () => "tsconfig.json",
        () => new Map([["a.ts", alone]]),
      ),
    );

  // 1.
  assert.equal(holds(`${comment}x;\n`), true);

  // 2.
  assert.equal(holds(`${comment}y;\n`), false);
}
