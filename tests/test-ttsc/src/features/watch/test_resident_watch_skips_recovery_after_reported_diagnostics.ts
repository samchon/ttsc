import assert from "node:assert/strict";

import { residentCheckNeedsRecovery } from "../../../../../packages/ttsc/src/compiler/internal/build/residentCheckNeedsRecovery";

/**
 * Verifies a watch does not schedule a recovery check after a resident host
 * reported the Program's diagnostics (#2136).
 *
 * A sibling configuration error used to drop that report, so the watch wrote
 * `recovery check` and type-checked the project again.
 *
 * 1. Ask the watch's decision for a failing acknowledged report.
 * 2. Ask it for a failing report that named no diagnostics, and for success.
 * 3. Require a recovery check only in the second case, which is the only case
 *    that writes the debug line.
 *
 * @evidence contracts/testing.md#behavioral-verification residentCheckNeedsRecovery is the predicate both watch cycles use before writing `recovery check`.
 * @evidence contracts/testing.md#independent-expectations The status and the acknowledgement are the inputs; the debug line is written only when the predicate is true.
 * @evidence contracts/testing.md#distinguishing-cases An acknowledged failure, an unacknowledged failure and a passing check are separate answers.
 * @evidence contracts/testing.md#execution-ownership The watch feature entry calls the production predicate in process and starts no compiler.
 */
export function test_resident_watch_skips_recovery_after_reported_diagnostics(): void {
  assert.equal(residentCheckNeedsRecovery(2, true), false);
  assert.equal(residentCheckNeedsRecovery(2, undefined), true);
  assert.equal(residentCheckNeedsRecovery(0, undefined), false);
  assert.equal(residentCheckNeedsRecovery(0, true), false);
}
