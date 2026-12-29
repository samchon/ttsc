import assert from "node:assert/strict";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { admitReport } from "../../../../../packages/unplugin/src/core/transform/diagnostics/admitReport";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a generation tells its host each thing once in a pass, and again in
 * the next one.
 *
 * A generation serves every module of a pass, so a report without this rule
 * comes once for each module. One that is silenced for good is missing from
 * every later build of the session.
 *
 * 1. Ask for reports about two subjects, twice each, within one pass.
 * 2. Ask for the same subjects in the next pass, and for one of a host without
 *    passes.
 * 3. Ask for another report about a subject that was told already.
 *
 * @evidence contracts/testing.md#behavioral-verification The rule that every reporter asks runs over one generation, and each answer is compared.
 * @evidence contracts/testing.md#independent-expectations The answers follow from the order of the questions, which the unit writes down beside them.
 * @evidence contracts/testing.md#distinguishing-cases A repeated subject against a new one, a pass against the next one and against none, and two reports about one subject.
 * @evidence contracts/testing.md#execution-ownership One in-process unit without files or processes. The reporters' own units hold the texts.
 */
export function test_a_report_is_told_once_for_each_pass_and_subject(): void {
  const cached: Pick<TtscCachedProjectTransform, "reported"> = {};
  const ledger = new TestFailureLedger();
  for (const [name, report, epoch, key, told] of [
    ["a first subject", "missingOutput", 1, "a.ts", true],
    ["the same subject", "missingOutput", 1, "a.ts", false],
    ["another subject", "missingOutput", 1, "b.ts", true],
    ["another report", "divergence", 1, "a.ts", true],
    ["a report without a subject", "diagnostics", 1, undefined, true],
    ["the same report", "diagnostics", 1, undefined, false],
    ["the next pass", "missingOutput", 2, "a.ts", true],
    ["the next pass again", "missingOutput", 2, "a.ts", false],
    ["the other report of the first pass", "divergence", 1, "a.ts", false],
    ["no pass", "diagnostics", undefined, undefined, true],
    ["no pass again", "diagnostics", undefined, undefined, false],
  ] as const)
    ledger.row(name, () =>
      assert.equal(admitReport(cached, report, epoch, key), told),
    );
  ledger.throwIfFailed("a report came too often or not at all");
}
