import assert from "node:assert/strict";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { selectReportedMembershipPolicy } from "../../../../../packages/unplugin/src/core/transform/generation/selectReportedMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the case rule a compile reports replaces the primed one, and counts
 * as learned only where the two differ.
 *
 * A learned rule walks the project again. A rule that is wrongly learned costs
 * that walk on every compile, and one that is missed keeps a wrong walk.
 *
 * 1. Prime each rule and pass results without a report, and assert the policy
 *    stays the same object.
 * 2. Report each rule in a success and in a failure, and assert the rule and
 *    whether it was learned.
 *
 * @evidence contracts/testing.md#behavioral-verification selectReportedMembershipPolicy answers for authored results, and its complete policy is compared.
 * @evidence contracts/testing.md#independent-expectations The primed and the reported rule are literals. Only their difference is news.
 * @evidence contracts/testing.md#distinguishing-cases Both primed rules against an absent, an equal and an opposite report, in a success, a failure and an exception.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on literal values. It reads no file and starts no compiler.
 */
export function test_reported_case_policy_and_retry_inputs_preserve_capture_facts(): void {
  const ledger = new TestFailureLedger();
  const output = path.resolve("case-policy-input", "output");
  const config = path.resolve("case-policy-input", "config.json");
  const silent: [string, ITtscCompilerTransformation][] = [
    ["a success without a graph", { type: "success", typescript: {} }],
    [
      "a graph without a rule",
      {
        type: "success",
        typescript: {},
        graph: { edges: {}, globals: [], configs: [] },
      },
    ],
    ["a failure", { type: "failure", typescript: {}, diagnostics: [] }],
    [
      "an exception",
      { type: "exception", error: new Error("literal no-report failure") },
    ],
  ];
  for (const primer of [false, true]) {
    const primed = {
      excludedDirectories: [output],
      inputExtensions: [".ts", ".tsx"],
      sources: [config],
      useCaseSensitiveFileNames: primer,
    };
    for (const [name, result] of silent)
      ledger.row(`primed ${primer}, ${name}`, () => {
        const selected = selectReportedMembershipPolicy(primed, result);
        assert.equal(selected.membershipPolicy, primed);
        assert.equal(selected.membershipPolicyLearned, false);
      });
    for (const report of [false, true])
      for (const type of ["success", "failure"] as const)
        ledger.row(`primed ${primer}, ${type} reports ${report}`, () => {
          const selected = selectReportedMembershipPolicy(primed, {
            type,
            typescript: {},
            diagnostics: [],
            graph: {
              edges: {},
              globals: [],
              configs: [],
              useCaseSensitiveFileNames: report,
            },
          });
          assert.equal(selected.membershipPolicyLearned, report !== primer);
          assert.deepEqual(selected.membershipPolicy, {
            excludedDirectories: [output],
            inputExtensions: [".ts", ".tsx"],
            sources: [config],
            useCaseSensitiveFileNames: report,
          });
          for (const list of [
            "excludedDirectories",
            "inputExtensions",
            "sources",
          ] as const)
            assert.equal(
              selected.membershipPolicy[list],
              primed[list],
              `${list} is not copied`,
            );
          assert.equal(
            primed.useCaseSensitiveFileNames,
            primer,
            "the primed policy stays as given",
          );
        });
  }
  ledger.throwIfFailed("the reported case rule");
}
