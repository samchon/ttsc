package linthost

import (
  "testing"
)

// TestUnicornPreferNumberPropertiesReportsObjectValuePositions verifies that
// a global is reported as the value of a property and as a shorthand.
//
// Both positions read the global. A rule that takes them for property names
// loses the references.
//
//  1. Lint an object that holds `normalize: parseFloat` and the shorthand
//     `parseInt`.
//  2. Require two findings.
//  3. Look for the authored message of each global.
//
// @evidence contracts/testing.md#behavioral-verification The engine must report both parseFloat property-value and parseInt shorthand references with their respective authored messages.
// @evidence contracts/testing.md#independent-expectations Both object value positions refer to global numeric helpers and independently require Number-qualified alternatives under the supported rule policy.
// @evidence contracts/testing.md#distinguishing-cases Property initializer and shorthand each report; their literal message set rejects a duplicated or dropped helper finding.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesReportsObjectValuePositions owns this object-value source as a discoverable Go unit entry; checker and rule/fix operations execute in the shared process without installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesReportsObjectValuePositions(t *testing.T) {
  source := "export {};\nconst options = { normalize: parseFloat, parseInt };\nvoid options;\n"
  _, _, findings := runRuleFindingsSnapshot(t, unicornPreferNumberPropertiesRuleName, source, nil)
  assertUnicornRuleErrorFindingIdentities(t, unicornPreferNumberPropertiesRuleName, findings)
  if len(findings) != 2 {
    t.Errorf("want findings for parseFloat and parseInt, got %+v", findings)
  }
  messages := map[string]bool{}
  for _, finding := range findings {
    messages[finding.Message] = true
  }
  for _, want := range []string{
    "Prefer `Number.parseFloat` over `parseFloat`.",
    "Prefer `Number.parseInt` over `parseInt`.",
  } {
    if !messages[want] {
      t.Errorf("missing %q in %+v", want, findings)
    }
  }
}
