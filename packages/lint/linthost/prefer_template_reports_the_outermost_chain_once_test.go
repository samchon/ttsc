package linthost

import "testing"

// TestPreferTemplateReportsTheOutermostChainOnce verifies a concatenation has one
// finding, on the outermost chain that its operands belong to.
//
// The search for that chain once read the whole outer chain again at each step,
// so a generated text of many parts took quadratic time. It now reads only what
// a step adds, which must not change where the finding stands.
//
//  1. Nest a chain in the parentheses of another one, and require the outer one.
//  2. Nest it in a sum without a string, and require the inner one.
//  3. Build a chain of two thousand operands, and require one finding.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed source, and the text of every finding is compared.
// @evidence contracts/testing.md#independent-expectations One rewrite of the outermost chain covers the chains inside it, while a sum of numbers is no concatenation.
// @evidence contracts/testing.md#distinguishing-cases A string stands left and right of the inner chain, and the sums around it hold none.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestPreferTemplateReportsTheOutermostChainOnce(t *testing.T) {
  assertRuleFindingRanges(t, "prefer-template", `f('a' + (b + 'c'));`, `'a' + (b + 'c')`)
  assertRuleFindingRanges(t, "prefer-template", `f((b + 'c') + d + ('e'));`, `(b + 'c') + d + ('e')`)
  assertRuleFindingRanges(t, "prefer-template", `f(d + ((b + 'c') + e));`, `b + 'c'`)
  assertRuleFindingRanges(t, "prefer-template", `f(d * (b + 'c'));`, `b + 'c'`)

  chain := "'a'"
  for range 1000 {
    chain += " + b + 'c'"
  }
  assertRuleFindingRanges(t, "prefer-template", "f("+chain+");", chain)
}
