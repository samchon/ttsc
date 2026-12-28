package linthost

import (
  "encoding/json"
  "testing"
)

// TestUnicornPreventAbbreviationsRejectsMalformedOptions verifies that every
// malformed option payload is refused.
//
// A key or a value the rule does not know would otherwise be dropped, and the
// author would believe it in force.
//
//  1. Pass each malformed payload to the validator: wrong shapes, unknown or
//     miscased keys, wrong value types and bad patterns.
//  2. Require an error for each.
//
// @evidence contracts/testing.md#behavioral-verification The actual options validator rejects every retained invalid literal payload.
// @evidence contracts/testing.md#independent-expectations The public option/dictionary/allow-list/regex schema independently rejects malformed shapes and invalid patterns.
// @evidence contracts/testing.md#distinguishing-cases Nonobject/null/unknown/case-misspelled keys, invalid option values, dictionary/allow-list types and bad/duplicate ignore patterns remain rejected.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsRejectsMalformedOptions owns its explicit variants and named subcases where present as a discoverable Go unit entry; Direct unicornPreventAbbreviations.ValidateOptions calls over the invalid literal JSON payloads run in the shared Go process without fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsRejectsMalformedOptions(t *testing.T) {
  invalid := []string{
    `[]`,
    `null`,
    `{"unknown":true}`,
    `{"CheckVariables":false}`,
    `{"checkVariables":null}`,
    `{"checkShorthandImports":"external"}`,
    `{"checkShorthandImports":null}`,
    `{"replacements":{"err":true}}`,
    `{"replacements":{"err":null}}`,
    `{"allowList":{"err":"yes"}}`,
    `{"ignore":["("]}`,
    `{"ignore":["^skip","^skip"]}`,
  }
  rule := unicornPreventAbbreviations{}
  for _, options := range invalid {
    if err := rule.ValidateOptions(json.RawMessage(options)); err == nil {
      t.Errorf("expected options to fail validation: %s", options)
    }
  }
}
