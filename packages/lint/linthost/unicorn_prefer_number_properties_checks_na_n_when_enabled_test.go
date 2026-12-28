package linthost

import (
  "encoding/json"
  "testing"
)

// TestUnicornPreferNumberPropertiesChecksNaNWhenEnabled verifies that
// `checkNaN` reports `NaN` and names `Number.NaN`.
//
// The option is off by default, so only a run with it on shows that the path
// exists.
//
//  1. Lint a read of `NaN` with `checkNaN` on.
//  2. Require one finding with the authored message.
//
// @evidence contracts/testing.md#behavioral-verification Actual rule execution enables checkNaN and requires the global constant to report.
// @evidence contracts/testing.md#independent-expectations The supported option enables the Number.NaN preference independently of the default-off behavior.
// @evidence contracts/testing.md#distinguishing-cases The enabled NaN fixture requires one ordinary finding with the literal Number.NaN message, distinguishing the option-specific constant from numeric helper reports.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesChecksNaNWhenEnabled owns this literal NaN fixture as a discoverable Go unit entry; checker and rule/fix operations execute in the shared process without installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesChecksNaNWhenEnabled(t *testing.T) {
  source := "export {};\nconst value = NaN;\nvoid value;\n"
  _, _, findings := runRuleFindingsSnapshot(
    t,
    unicornPreferNumberPropertiesRuleName,
    source,
    json.RawMessage(`{"checkNaN":true}`),
  )
  assertUnicornRuleErrorFindingIdentities(t, unicornPreferNumberPropertiesRuleName, findings)
  if len(findings) != 1 || findings[0].Message != "Prefer `Number.NaN` over `NaN`." {
    t.Fatalf("checkNaN mismatch: %+v", findings)
  }
}
