import assert from "node:assert/strict";

import { projectInputEventShouldNotify } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputEventShouldNotify";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies an event of a declared input asks for a build when a content or the
 * set of inputs changed, and never because its path is declared.
 *
 * A system also tells of a file that was only read or touched. A build for each
 * of these events would find what the last one found.
 *
 * 1. Tell of an unchanged declared file, and of nothing by name: neither builds.
 * 2. Change a content, and then the set of inputs, with and without a match: each
 *    builds.
 *
 * @evidence contracts/testing.md#behavioral-verification The production predicate answers for each event.
 * @evidence contracts/testing.md#independent-expectations Each answer is written beside its event.
 * @evidence contracts/testing.md#distinguishing-cases Every kind of change stands with and without a match, and a match stands alone.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over literal events; it reads no file and starts nothing.
 */
export function test_a_project_input_notifies_for_a_change_and_not_for_a_match(): void {
  const ledger = new TestFailureLedger();
  for (const [contentChanged, membershipChanged, notifies] of [
    [false, false, false],
    [true, false, true],
    [false, true, true],
  ] as const)
    for (const directlyMatched of [true, false])
      ledger.row(
        JSON.stringify({ contentChanged, directlyMatched, membershipChanged }),
        () =>
          assert.equal(
            projectInputEventShouldNotify({
              contentChanged,
              directlyMatched,
              membershipChanged,
            }),
            notifies,
          ),
      );
  ledger.throwIfFailed("an event was admitted wrongly");
}
