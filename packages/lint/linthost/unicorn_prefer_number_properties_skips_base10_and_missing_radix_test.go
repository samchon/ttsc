package linthost

import (
  "testing"
)

// TestUnicornPreferNumberPropertiesSkipsBase10AndMissingRadix verifies that
// `parseInt` without a radix or with radix 10 is accepted.
//
// The documentation of the rule leaves these calls alone. The call with radix
// 2 shows that the exemption does not reach further.
//
//  1. Lint a call without a radix and one with radix 10, and require silence.
//  2. Lint the same call with radix 2.
//  3. Require one finding.
//
// @evidence contracts/testing.md#behavioral-verification The actual checker-backed rule accepts relaxed parseInt calls while its radix-2 counterpart must still report.
// @evidence contracts/testing.md#independent-expectations The supported no-radix/base-10 policy independently exempts those call forms without exempting other radix values.
// @evidence contracts/testing.md#distinguishing-cases Missing radix and explicit radix 10 are clean; explicit radix 2 is the reported adjacent boundary.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesSkipsBase10AndMissingRadix owns these literal variants as a discoverable Go unit entry; checker and rule/fix operations execute in the shared process without installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesSkipsBase10AndMissingRadix(t *testing.T) {
  for _, source := range []string{
    "export {};\nconst raw = \"10\";\nvoid parseInt(raw);\n",
    "export {};\nconst raw = \"10\";\nvoid parseInt(raw, 10);\n",
  } {
    _, _, findings := runRuleFindingsSnapshot(t, unicornPreferNumberPropertiesRuleName, source, nil)
    assertUnicornRuleErrorFindingIdentities(t, unicornPreferNumberPropertiesRuleName, findings)
    if len(findings) != 0 {
      t.Errorf("base-10 / no-radix parseInt must be valid, got %+v for %q", findings, source)
    }
  }
  source := "export {};\nconst raw = \"10\";\nvoid parseInt(raw, 2);\n"
  _, _, findings := runRuleFindingsSnapshot(t, unicornPreferNumberPropertiesRuleName, source, nil)
  assertUnicornRuleErrorFindingIdentities(t, unicornPreferNumberPropertiesRuleName, findings)
  if len(findings) != 1 {
    t.Fatalf("radix-2 parseInt must fire, got %+v", findings)
  }
}
