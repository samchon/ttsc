package linthost

import (
  "strings"
  "testing"
)

// TestUnicornPreferNumberPropertiesSuggestsUnsafeIsNaN verifies that `isNaN`
// on a value of unknown type gets a suggestion and no automatic fix.
//
// `isNaN` converts its argument and `Number.isNaN` does not, so the
// replacement can change the result. Only the author can choose it.
//
//  1. Lint `isNaN` on a value of type `any`.
//  2. Require one finding without a fix.
//  3. Compare the title, the range and the text of its one suggestion.
//
// @evidence contracts/testing.md#behavioral-verification Actual rule execution requires one suggestion, no automatic fix, the authored title and the exact callee-only Number.isNaN edit.
// @evidence contracts/testing.md#independent-expectations Global isNaN coerces values while Number.isNaN does not; an any-typed input cannot justify an automatic rewrite. Literal replacement text and authored identifier offsets establish the suggestion independently.
// @evidence contracts/testing.md#distinguishing-cases The any argument has no automatic fix; the numeric-input host separately owns its automatic-fix counterpart. The edit must preserve input and the call syntax.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesSuggestsUnsafeIsNaN owns this any-typed call as a discoverable Go unit entry; checker and rule/fix operations execute in the shared process without installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesSuggestsUnsafeIsNaN(t *testing.T) {
  source := "export {};\ndeclare const input: any;\nvoid isNaN(input);\n"
  _, _, findings := runRuleFindingsSnapshot(t, unicornPreferNumberPropertiesRuleName, source, nil)
  assertUnicornRuleErrorFindingIdentities(t, unicornPreferNumberPropertiesRuleName, findings)
  if len(findings) != 1 {
    t.Fatalf("want one finding, got %+v", findings)
  }
  if len(findings[0].Fix) != 0 {
    t.Fatalf("unsafe isNaN must not carry an automatic fix, got %+v", findings[0].Fix)
  }
  if len(findings[0].Suggestions) != 1 ||
    findings[0].Suggestions[0].Title != "Replace `isNaN` with `Number.isNaN`." {
    t.Fatalf("suggestion mismatch: %+v", findings[0].Suggestions)
  }
  start := strings.Index(source, "isNaN(input)")
  edits := findings[0].Suggestions[0].Edits
  if len(edits) != 1 || edits[0].Pos != start || edits[0].End != start+len("isNaN") || edits[0].Text != "Number.isNaN" {
    t.Fatalf("unsafe isNaN suggestion must replace only the callee with Number.isNaN: %+v", edits)
  }
}
