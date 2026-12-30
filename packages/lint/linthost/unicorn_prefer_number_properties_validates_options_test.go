package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestUnicornPreferNumberPropertiesValidatesOptions verifies that only the
// boolean keys `checkInfinity` and `checkNaN` are accepted.
//
// A misspelled key or a value of another type would otherwise leave the
// default in force without a word.
//
//  1. Build the engine with each valid payload and require the type checker
//     to stay requested.
//  2. Build it with each invalid payload.
//  3. Compare the configuration error, and require the rule not to run.
//
// @evidence contracts/testing.md#behavioral-verification The actual options validator accepts supported booleans and rejects malformed payloads instead of silently disabling the rule.
// @evidence contracts/testing.md#independent-expectations The public checkInfinity/checkNaN boolean schema independently establishes the literal valid/invalid option forms.
// @evidence contracts/testing.md#distinguishing-cases Authored legal boolean forms and malformed shapes remain distinct; enabled and default hosts verify the resulting lint behavior.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreferNumberPropertiesValidatesOptions owns these literal option payloads as a discoverable Go unit entry; actual engine construction and configuration validation execute in the shared process without running a checker or rule/fix operation, installing a consumer, building a native producer or starting a product host.
func TestUnicornPreferNumberPropertiesValidatesOptions(t *testing.T) {
  valid := []json.RawMessage{
    nil,
    json.RawMessage(`{}`),
    json.RawMessage(`{"checkInfinity":true}`),
    json.RawMessage(`{"checkNaN":false}`),
    json.RawMessage(`{"checkInfinity":true,"checkNaN":true}`),
  }
  for _, options := range valid {
    engine := NewEngineWithResolver(InlineRuleResolver{
      Rules:   RuleConfig{unicornPreferNumberPropertiesRuleName: SeverityError},
      Options: RuleOptionsMap{unicornPreferNumberPropertiesRuleName: options},
    })
    if err := engine.ConfigError(); err != nil {
      t.Errorf("valid options %s were rejected: %v", options, err)
    }
    if !engine.NeedsTypeChecker() {
      t.Errorf("valid options %s lost the checker requirement", options)
    }
  }

  invalid := []struct {
    options json.RawMessage
    want    string
  }{
    {options: json.RawMessage(`null`), want: "options must be an object"},
    {options: json.RawMessage(`[]`), want: "options must be an object"},
    {options: json.RawMessage(`{"checkInfinity":null}`), want: `option "checkInfinity" must be a boolean`},
    {options: json.RawMessage(`{"checkNaN":"yes"}`), want: `option "checkNaN" must be a boolean`},
    {options: json.RawMessage(`{"unknown":true}`), want: `unknown option "unknown"`},
  }
  for _, test := range invalid {
    engine := NewEngineWithResolver(InlineRuleResolver{
      Rules:   RuleConfig{unicornPreferNumberPropertiesRuleName: SeverityError},
      Options: RuleOptionsMap{unicornPreferNumberPropertiesRuleName: test.options},
    })
    err := engine.ConfigError()
    if err == nil || !strings.Contains(err.Error(), test.want) {
      t.Errorf("invalid options %s mismatch: want %q, got %v", test.options, test.want, err)
    }
    if _, active := engine.enabled[unicornPreferNumberPropertiesRuleName]; active {
      t.Errorf("invalid options %s entered the dispatch table: %v", test.options, engine.enabled)
    }
  }
}
