package linthost

import (
  "testing"
)

// TestUnicornPreferNumberPropertiesLeavesInfinityAndNaNUnderDefaults verifies
// that `Infinity`, `-Infinity` and `NaN` are accepted under the default
// options.
//
// Both options start as false, and the runs with an option on cannot show
// what the rule does without it.
//
//  1. Lint the three constants with no options.
//  2. Require no finding.
//
// @evidence contracts/testing.md#behavioral-verification The engine accepts Infinity and NaN when their corresponding checks are left at default-off settings.
// @evidence contracts/testing.md#independent-expectations The supported options independently disable these constants by default; silence is not inferred from current product output.
// @evidence contracts/testing.md#distinguishing-cases Both constant names remain clean under defaults; separate enabled-option hosts own their report counterparts.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesLeavesInfinityAndNaNUnderDefaults owns this default-options source as a discoverable Go unit entry; checker and rule/fix operations execute in the shared process without installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesLeavesInfinityAndNaNUnderDefaults(t *testing.T) {
  source := "export {};\nconst values = [Infinity, -Infinity, NaN];\nvoid values;\n"
  _, _, findings := runRuleFindingsSnapshot(t, unicornPreferNumberPropertiesRuleName, source, nil)
  assertUnicornRuleErrorFindingIdentities(t, unicornPreferNumberPropertiesRuleName, findings)
  if len(findings) != 0 {
    t.Fatalf("Infinity and NaN are off by default, got %+v", findings)
  }
}
