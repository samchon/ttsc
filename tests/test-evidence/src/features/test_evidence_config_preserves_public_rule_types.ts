import {
  type ITtscEvidenceGraphConfig,
  type ITtscEvidenceRules,
  evidence,
} from "@ttsc/evidence";
import type { ITtscLintConfig } from "@ttsc/lint";
import assert from "node:assert/strict";

/**
 * Verifies the package's public lint rule configuration accepts only the
 * options that each rule consumes.
 *
 * 1. Typecheck a consumer configuration importing the public plugin and types.
 * 2. Require compile errors for options given to the two optionless rules.
 * 3. Check the contributor descriptor publishes the configured rule names.
 *
 * @evidence contracts/testing.md#behavioral-verification The unit compiler checks authored configs against the exported lint and Evidence types. The runtime assertion reads the real plugin descriptor and checks its literal registered rule names.
 * @evidence contracts/testing.md#independent-expectations The rule names, graph claim options and optionless severities are literal public configuration examples. The compiler requires each @ts-expect-error to correspond to a genuine rejected tuple.
 * @evidence contracts/testing.md#distinguishing-cases Bare severities are accepted for singular and review. Giving either an options tuple is rejected. The graph accepts strict and checklist flags on separate references, a rooted TypeScript claim and a Markdown file claim with a TypeScript reference.
 * @evidence contracts/testing.md#execution-ownership The test-evidence program typechecks this file before discovering its named feature. The package export supplies its descriptor; the consumer and backend boundaries independently cover native loading and outcome transport.
 */
export function test_evidence_config_preserves_public_rule_types(): void {
  const graph = {
    claims: [
      {
        type: "typescript",
        files: ["src/**/*.ts"],
        symbol: "function",
        reference: [
          {
            type: "markdown",
            files: ["docs/spec.md"],
            symbol: "h2",
            noEvidenceExclude: true,
            uniqueEvidence: true,
            singleEvidencePerSymbol: true,
          },
          {
            type: "markdown",
            files: ["docs/checklist.md"],
            symbol: "h2",
            checklist: true,
          },
        ],
      },
      {
        type: "typescript",
        root: "../absent",
        files: ["src/**/*.ts"],
        symbol: "type",
        reference: { type: "markdown", files: ["docs/**"], symbol: "h2" },
      },
      {
        type: "markdown",
        files: ["docs/**/*.md"],
        symbol: "file",
        reference: { type: "typescript", files: ["src/**/*.ts"] },
      },
    ],
  } satisfies ITtscEvidenceGraphConfig;
  const config = {
    plugins: { evidence },
    rules: {
      "evidence/graph": ["error", graph],
      "evidence/singular": "error",
      "evidence/review": "warning",
    },
  } satisfies ITtscLintConfig<ITtscEvidenceRules>;
  const rejected = {
    plugins: { evidence },
    rules: {
      // @ts-expect-error singular accepts only a severity.
      "evidence/singular": ["error", { anything: true }],
      // @ts-expect-error review accepts only a severity.
      "evidence/review": ["error", { anything: true }],
    },
  } satisfies ITtscLintConfig<ITtscEvidenceRules>;
  void rejected;

  assert.equal(config.plugins.evidence.meta.namespace, "evidence");
  assert.deepEqual(config.plugins.evidence.rules, [
    "graph",
    "singular",
    "documented",
    "todo",
    "review",
  ]);
}
