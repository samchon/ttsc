package linthost

import "testing"

// TestNoMixedOperatorsAllowsSameOperatorChain verifies `a && b && c` is NOT
// flagged.
//
// A repeated operator carries no grouping ambiguity, so upstream's
// isMixedWithParent requires the child and parent operators to DIFFER. This
// pins the same-operator short-circuit so associative chains stay silent.
//
//  1. Write `const x = a && b && c;`.
//  2. Enable no-mixed-operators with allowSamePrecedence off, because the
//     default exempts the chain by its precedence already.
//  3. Assert zero findings.
//
// @evidence contracts/testing.md#behavioral-verification Permits a&&b&&c.
// @evidence contracts/testing.md#independent-expectations Repeated identical operator has no mixed-operator ambiguity; the independently authored zero result follows that contract.
// @evidence contracts/testing.md#distinguishing-cases allowSamePrecedence is off, so only the comparison of the operators exempts the chain. The same option reports a + b - c in TestNoMixedOperatorsReportsBothOperatorTokens.
// @evidence contracts/testing.md#execution-ownership assertRuleSkipsSourceWithOptions executes this entry's exact authored source through the enabled engine rule; this Test owns its zero-finding comparison. Execution stays in the lint Go process without consumer installation or native product-host builds/launches.
func TestNoMixedOperatorsAllowsSameOperatorChain(t *testing.T) {
  assertRuleSkipsSourceWithOptions(
    t,
    "no-mixed-operators",
    "const x = a && b && c;\n",
    `{"allowSamePrecedence":false}`,
  )
}
